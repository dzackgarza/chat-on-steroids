CREATE EXTENSION pg_trgm;

CREATE FUNCTION recording_clean(value json) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT CASE WHEN strpos(value::text, '\u0000') = 0 THEN value::jsonb
        ELSE regexp_replace(value::text, '(?<!\\)((?:\\\\)*)\\u0000', '\1' || chr(65533), 'g')::jsonb
    END
$$;

CREATE FUNCTION recording_normal(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT lower(normalize(value, NFKC) COLLATE "und-x-icu") COLLATE "default"
$$;

CREATE FUNCTION recording_pattern(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT '%' || regexp_replace(recording_normal(value), '([\\%_])', '\\\1', 'g') || '%'
$$;

CREATE FUNCTION recording_text(arguments jsonb, outcome jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT coalesce(recording_normal(string_agg(leaf #>> '{}', chr(10))), '')
    FROM (
        SELECT jsonb_path_query(arguments, 'strict $.**')
        UNION ALL
        SELECT jsonb_path_query(outcome, 'strict $.**')
    ) AS leaves (leaf)
    WHERE jsonb_typeof(leaf) IN ('string', 'number')
$$;

ALTER TABLE recording_sessions
    ALTER COLUMN workstream DROP NOT NULL,
    ADD COLUMN conversation_id text,
    ADD COLUMN title text,
    ADD COLUMN title_revision bigint,
    ADD COLUMN ended_us bigint,
    ADD UNIQUE (namespace, conversation_id);

CREATE UNIQUE INDEX recording_sessions_unattributed ON recording_sessions (namespace)
    WHERE workstream IS NULL AND conversation_id IS NULL;

INSERT INTO recording_sessions (namespace, first_occurred_us, last_occurred_us)
SELECT namespace, min(occurred_us), max(occurred_us + duration_ms * 1000)
FROM recording_events WHERE session_id IS NULL GROUP BY namespace;

CREATE INDEX recording_sessions_recent
    ON recording_sessions (namespace, (last_occurred_us / 1000) DESC, session_id DESC);

ALTER TABLE recording_events
    DROP CONSTRAINT recording_events_check,
    DROP CONSTRAINT recording_events_namespace_session_id_workstream_fkey,
    ADD FOREIGN KEY (namespace, session_id)
        REFERENCES recording_sessions (namespace, session_id) ON DELETE CASCADE,
    ADD FOREIGN KEY (namespace, session_id, workstream)
        REFERENCES recording_sessions (namespace, session_id, workstream) ON DELETE CASCADE,
    ADD COLUMN parent_id text,
    ADD COLUMN conversation_id text,
    ADD COLUMN turn_id text,
    ADD COLUMN message_id text,
    ADD COLUMN revision bigint,
    ADD COLUMN final boolean NOT NULL DEFAULT false,
    ADD COLUMN attribution text CHECK (attribution IN ('claim', 'request', 'conversation')),
    ADD COLUMN origin bigint,
    ADD COLUMN search text NOT NULL DEFAULT '',
    ADD COLUMN characters bigint GENERATED ALWAYS AS (length(search)) STORED,
    ADD COLUMN kind text GENERATED ALWAYS AS (CASE
        WHEN source <> 'conversation' THEN 'tools'
        WHEN tool = 'user_message' THEN 'user'
        WHEN tool = 'assistant_message' THEN 'assistant'
        ELSE 'sends'
    END) STORED,
    ADD COLUMN failed boolean GENERATED ALWAYS AS (
        status = 'error' OR source = 'conversation' AND status IN ('refused', 'providerError')
    ) STORED;

UPDATE recording_events AS e SET
    session_id = coalesce(e.session_id, (
        SELECT s.session_id FROM recording_sessions AS s
        WHERE s.namespace = e.namespace AND s.workstream IS NULL AND s.conversation_id IS NULL
    )),
    attribution = CASE WHEN workstream IS NOT NULL THEN 'claim' END,
    search = recording_text(recording_clean(args), recording_clean(result));

ALTER TABLE recording_events
    ALTER COLUMN session_id SET NOT NULL,
    ALTER COLUMN search DROP DEFAULT;

CREATE UNIQUE INDEX recording_events_message
    ON recording_events (namespace, session_id, tool, message_id)
    WHERE message_id IS NOT NULL AND status <> 'conflict';

CREATE INDEX recording_events_request ON recording_events (namespace, request_id);

CREATE INDEX recording_events_conversation
    ON recording_events (namespace, conversation_id, session_id);

DROP INDEX recording_events_chronology;

CREATE INDEX recording_events_chronology
    ON recording_events (namespace, session_id, occurred_us, coalesce(origin, sequence));

CREATE UNIQUE INDEX recording_events_place
    ON recording_events (namespace, session_id, (coalesce(origin, sequence)));

CREATE INDEX recording_events_counts
    ON recording_events (namespace, session_id, kind, source, failed) INCLUDE (characters, sequence);

CREATE INDEX recording_events_search ON recording_events USING gin (search gin_trgm_ops);

CREATE TABLE recording_deliveries (
    namespace text PRIMARY KEY,
    id text NOT NULL
);

CREATE TABLE recording_requests (
    namespace text NOT NULL,
    request_id text NOT NULL,
    conversation_id text NOT NULL,
    message_id text NOT NULL,
    turn_id text,
    event_id text NOT NULL,
    PRIMARY KEY (namespace, request_id, conversation_id, message_id),
    FOREIGN KEY (namespace, event_id) REFERENCES recording_events (namespace, id) ON DELETE CASCADE
);

CREATE INDEX recording_requests_event ON recording_requests (namespace, event_id);

CREATE TABLE recording_assets (
    namespace text NOT NULL,
    digest text NOT NULL,
    content bytea NOT NULL,
    size bigint GENERATED ALWAYS AS (octet_length(content)) STORED,
    PRIMARY KEY (namespace, digest),
    CHECK (digest = encode(sha256(content), 'hex'))
);

CREATE TABLE recording_references (
    namespace text NOT NULL,
    event_id text NOT NULL,
    position integer NOT NULL,
    digest text NOT NULL,
    mime text NOT NULL,
    PRIMARY KEY (namespace, event_id, position),
    FOREIGN KEY (namespace, event_id) REFERENCES recording_events (namespace, id) ON DELETE CASCADE,
    FOREIGN KEY (namespace, digest) REFERENCES recording_assets (namespace, digest)
);

CREATE INDEX recording_references_digest ON recording_references (namespace, digest);

CREATE FUNCTION recording_attribute(scope text, requests text[]) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO recording_sessions (namespace, first_occurred_us, last_occurred_us)
    SELECT namespace, min(occurred_us), max(occurred_us + duration_ms * 1000)
    FROM recording_events
    WHERE namespace = scope AND request_id = ANY (requests) AND source <> 'conversation'
      AND workstream IS NULL
    GROUP BY namespace
    ON CONFLICT DO NOTHING;
    WITH evidence AS (
        SELECT request_id,
               CASE WHEN count(DISTINCT conversation_id) = 1 THEN min(conversation_id) END AS chat,
               CASE WHEN count(DISTINCT turn_id) = 1 THEN min(turn_id) END AS turn
        FROM recording_requests
        WHERE namespace = scope AND request_id = ANY (requests)
        GROUP BY request_id
    ), moved AS (
        UPDATE recording_events AS e SET
            conversation_id = r.chat,
            turn_id = CASE WHEN r.chat IS NOT NULL THEN r.turn END,
            session_id = CASE WHEN e.workstream IS NOT NULL THEN e.session_id
                ELSE coalesce(s.session_id, loose.session_id) END,
            attribution = CASE
                WHEN e.workstream IS NOT NULL THEN 'claim'
                WHEN s.session_id IS NOT NULL THEN 'request'
            END,
            origin = coalesce(e.origin, e.sequence),
            sequence = DEFAULT
        FROM evidence AS r
        LEFT JOIN recording_sessions AS s ON s.namespace = scope AND s.conversation_id = r.chat
        LEFT JOIN recording_sessions AS loose ON loose.namespace = scope
            AND loose.workstream IS NULL AND loose.conversation_id IS NULL
        WHERE e.namespace = scope AND e.request_id = r.request_id AND e.source <> 'conversation'
          AND e.conversation_id IS DISTINCT FROM r.chat
        RETURNING e.session_id, e.occurred_us, e.occurred_us + e.duration_ms * 1000 AS until_us
    ), spans AS (
        SELECT session_id, min(occurred_us) AS first_us, max(until_us) AS last_us
        FROM moved GROUP BY session_id
    )
    UPDATE recording_sessions AS s SET
        first_occurred_us = least(s.first_occurred_us, spans.first_us),
        last_occurred_us = greatest(s.last_occurred_us, spans.last_us)
    FROM spans WHERE s.namespace = scope AND s.session_id = spans.session_id;
    DELETE FROM recording_sessions AS s
    WHERE s.namespace = scope AND s.workstream IS NULL AND s.conversation_id IS NULL
      AND NOT EXISTS (
        SELECT FROM recording_events AS e
        WHERE e.namespace = scope AND e.session_id = s.session_id
    )
$$;

CREATE FUNCTION recording_apply(header json, arguments json, outcome json, files json) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    item recording_events := json_populate_record(NULL::recording_events, header);
    kept recording_events;
    clean jsonb := recording_clean(arguments);
    until_us bigint;
    requests text[];
    file record;
    bytes bytea;
    known boolean;
BEGIN
    IF EXISTS (SELECT FROM recording_events WHERE namespace = item.namespace AND id = item.id)
        OR EXISTS (SELECT FROM recording_deliveries WHERE namespace = item.namespace AND id = item.id)
    THEN
        RETURN;
    END IF;
    INSERT INTO recording_deliveries (namespace, id) VALUES (item.namespace, item.id)
    ON CONFLICT (namespace) DO UPDATE SET id = EXCLUDED.id;
    until_us := item.occurred_us + item.duration_ms * 1000;
    IF item.source = 'conversation' THEN
        item.attribution := CASE WHEN item.conversation_id IS NOT NULL THEN 'conversation' END;
    ELSE
        SELECT min(conversation_id), CASE WHEN count(DISTINCT turn_id) = 1 THEN min(turn_id) END
        INTO item.conversation_id, item.turn_id
        FROM recording_requests
        WHERE namespace = item.namespace AND request_id = item.request_id
        HAVING count(DISTINCT conversation_id) = 1;
        item.attribution := CASE
            WHEN item.workstream IS NOT NULL THEN 'claim'
            WHEN item.conversation_id IS NOT NULL THEN 'request'
        END;
    END IF;
    INSERT INTO recording_sessions (
        namespace, workstream, conversation_id, first_occurred_us, last_occurred_us
    ) VALUES (
        item.namespace, item.workstream,
        CASE WHEN item.workstream IS NULL THEN item.conversation_id END,
        item.occurred_us, until_us
    ) ON CONFLICT DO NOTHING;
    UPDATE recording_sessions SET
        first_occurred_us = least(first_occurred_us, item.occurred_us),
        last_occurred_us = greatest(last_occurred_us, until_us),
        ended_us = CASE
            WHEN item.source = 'mcp' AND item.tool = 'workstream' AND item.status = 'ok'
                AND clean ->> 'action' = 'done' THEN greatest(ended_us, until_us)
            ELSE ended_us
        END
    WHERE namespace = item.namespace AND CASE
        WHEN item.workstream IS NOT NULL THEN workstream = item.workstream
        WHEN item.conversation_id IS NOT NULL THEN conversation_id = item.conversation_id
        ELSE workstream IS NULL AND conversation_id IS NULL
    END
    RETURNING session_id INTO STRICT item.session_id;
    UPDATE recording_sessions SET
        title = header ->> 'title', title_revision = (header ->> 'title_revision')::bigint
    WHERE namespace = item.namespace AND session_id = item.session_id
      AND (header ->> 'title_revision')::bigint > coalesce(title_revision, -1);
    item.search := recording_text(clean, recording_clean(outcome));
    IF item.message_id IS NOT NULL THEN
        SELECT * INTO kept FROM recording_events
        WHERE namespace = item.namespace AND session_id = item.session_id AND tool = item.tool
          AND message_id = item.message_id AND status <> 'conflict'
        FOR UPDATE;
        IF FOUND THEN
            IF (item.final, item.revision) > (kept.final, kept.revision) THEN
                UPDATE recording_events SET revision = item.revision
                WHERE namespace = kept.namespace AND id = kept.id;
                IF item.final <> kept.final OR outcome::text <> kept.result::text THEN
                    UPDATE recording_events SET
                        final = item.final, status = item.status, result = outcome,
                        search = item.search, turn_id = coalesce(turn_id, item.turn_id),
                        request_id = coalesce(request_id, item.request_id),
                        origin = coalesce(origin, sequence), sequence = DEFAULT
                    WHERE namespace = kept.namespace AND id = kept.id;
                END IF;
                RETURN;
            END IF;
            IF (item.final, item.revision) < (kept.final, kept.revision)
                OR outcome::text = kept.result::text THEN
                RETURN;
            END IF;
            item.status := 'conflict';
        END IF;
    END IF;
    INSERT INTO recording_events (
        namespace, id, session_id, workstream, occurred_us, source, tool, claim_id, request_id,
        operation_id, terminal_id, status, duration_ms, args, result, parent_id, conversation_id,
        turn_id, message_id, revision, final, attribution, search
    ) VALUES (
        item.namespace, item.id, item.session_id, item.workstream, item.occurred_us, item.source,
        item.tool, item.claim_id, item.request_id, item.operation_id, item.terminal_id, item.status,
        item.duration_ms, arguments, outcome, item.parent_id, item.conversation_id, item.turn_id,
        item.message_id, item.revision, coalesce(item.final, false), item.attribution, item.search
    );
    INSERT INTO recording_requests (
        namespace, request_id, conversation_id, message_id, turn_id, event_id
    )
    SELECT item.namespace, e.request_id, item.conversation_id, e.message_id, e.turn_id, item.id
    FROM json_to_recordset(header -> 'evidence')
        AS e (request_id text, message_id text, turn_id text)
    ON CONFLICT DO NOTHING;
    SELECT array_agg(e.request_id) INTO requests
    FROM json_to_recordset(header -> 'evidence') AS e (request_id text);
    PERFORM recording_attribute(item.namespace, requests);
    FOR file IN
        SELECT f.position, f.value ->> 'digest' AS digest, f.value ->> 'mime' AS mime,
               f.value ->> 'data' AS data
        FROM json_array_elements(CASE json_typeof(files) WHEN 'array' THEN files END)
            WITH ORDINALITY AS f (value, position)
    LOOP
        bytes := decode(file.data, 'base64');
        known := EXISTS (
            SELECT FROM recording_assets
            WHERE namespace = item.namespace AND digest = file.digest
        );
        CONTINUE WHEN NOT known AND octet_length(bytes) + (
            SELECT coalesce(sum(size), 0) FROM recording_assets WHERE namespace = item.namespace
        ) > 2147483648;
        CONTINUE WHEN octet_length(bytes) + (
            SELECT coalesce(sum(a.size), 0) FROM recording_assets AS a
            WHERE a.namespace = item.namespace AND a.digest <> file.digest AND a.digest IN (
                SELECT r.digest FROM recording_events AS e
                JOIN recording_references AS r ON r.namespace = e.namespace AND r.event_id = e.id
                WHERE e.namespace = item.namespace AND e.session_id = item.session_id
            )
        ) > 201326592;
        INSERT INTO recording_assets (namespace, digest, content)
        VALUES (item.namespace, file.digest, bytes) ON CONFLICT DO NOTHING;
        INSERT INTO recording_references (namespace, event_id, position, digest, mime)
        VALUES (item.namespace, item.id, file.position, file.digest, file.mime);
    END LOOP;
END
$$;

CREATE FUNCTION recording_remove(scope text, sessions text[], events text[]) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
    digests text[];
    removed bigint;
BEGIN
    SELECT array_agg(DISTINCT r.digest) INTO digests
    FROM recording_events AS e
    JOIN recording_references AS r ON r.namespace = e.namespace AND r.event_id = e.id
    WHERE e.namespace = scope AND (e.session_id = ANY (sessions) OR e.id = ANY (events));
    DELETE FROM recording_events WHERE namespace = scope AND id = ANY (events);
    DELETE FROM recording_sessions WHERE namespace = scope AND session_id = ANY (sessions);
    GET DIAGNOSTICS removed = ROW_COUNT;
    DELETE FROM recording_assets AS a
    WHERE a.namespace = scope AND a.digest = ANY (digests) AND NOT EXISTS (
        SELECT FROM recording_references AS r
        WHERE r.namespace = a.namespace AND r.digest = a.digest
    );
    RETURN removed;
END
$$;

CREATE FUNCTION recording_retain(scope text, cutoff_us bigint, held text[]) RETURNS bigint
LANGUAGE sql AS $$
    SELECT recording_remove(scope, ARRAY(
        SELECT session_id FROM recording_sessions
        WHERE namespace = scope AND last_occurred_us < cutoff_us
          AND (workstream IS NULL OR workstream <> ALL (held))
    ), ARRAY(
        SELECT e.id FROM recording_events AS e
        JOIN recording_sessions AS s USING (namespace, session_id)
        WHERE e.namespace = scope AND e.occurred_us < cutoff_us
          AND s.workstream IS NULL AND s.conversation_id IS NULL
    ))
$$;

CREATE VIEW recording_summaries AS
SELECT s.namespace, s.session_id,
       coalesce(s.title, s.workstream, s.conversation_id, 'Unattributed activity') AS title,
       s.workstream,
       coalesce(s.conversation_id, chats.ids[1]) AS conversation_id,
       coalesce(chats.ids, '{}') AS conversations,
       s.first_occurred_us, s.last_occurred_us,
       CASE WHEN s.ended_us = s.last_occurred_us THEN s.ended_us END AS ended_us,
       counts.*
FROM recording_sessions AS s
CROSS JOIN LATERAL (
    SELECT count(*) AS events, coalesce(max(sequence), 0) AS latest,
           count(*) FILTER (WHERE kind = 'user') AS user_messages,
           count(*) FILTER (WHERE source = 'mcp') AS tool_calls,
           count(*) FILTER (WHERE failed) AS errors,
           (coalesce(sum(characters) FILTER (
               WHERE kind <> 'sends' AND source <> 'terminal'
           ), 0) / 4)::bigint AS estimated_tokens
    FROM recording_events AS e
    WHERE e.namespace = s.namespace AND e.session_id = s.session_id
) AS counts
CROSS JOIN LATERAL (
    SELECT array_agg(chat ORDER BY recent DESC, chat) AS ids
    FROM (
        SELECT conversation_id AS chat, max(occurred_us) AS recent
        FROM recording_events AS e
        WHERE e.namespace = s.namespace AND e.session_id = s.session_id
          AND conversation_id IS NOT NULL
        GROUP BY conversation_id
    ) AS seen
) AS chats;

CREATE VIEW recording_details AS
SELECT e.namespace, e.session_id, e.sequence, e.origin, coalesce(e.origin, e.sequence) AS place, e.id,
       e.parent_id, e.occurred_us, e.source, e.kind, e.tool, e.status, e.failed, e.duration_ms,
       e.workstream, e.claim_id, e.request_id, e.operation_id, e.terminal_id, e.attribution,
       e.conversation_id, e.turn_id, e.message_id, e.revision, e.final, e.args, e.result, (
    SELECT coalesce(json_agg(json_build_object(
        'position', r.position, 'digest', r.digest, 'mime', r.mime, 'size', a.size
    ) ORDER BY r.position), '[]')
    FROM recording_references AS r
    JOIN recording_assets AS a ON a.namespace = r.namespace AND a.digest = r.digest
    WHERE r.namespace = e.namespace AND r.event_id = e.id
) AS assets
FROM recording_events AS e;
