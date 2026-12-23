CREATE TABLE recording_contributions (
    namespace text NOT NULL,
    id text NOT NULL,
    PRIMARY KEY (namespace, id)
);

INSERT INTO recording_contributions (namespace, id)
SELECT namespace, id FROM recording_events;

ALTER TABLE recording_events
    DROP CONSTRAINT recording_events_namespace_session_id_workstream_fkey,
    ADD FOREIGN KEY (namespace, session_id, workstream)
        REFERENCES recording_sessions (namespace, session_id, workstream)
        ON DELETE CASCADE;

CREATE INDEX recording_sessions_recent
    ON recording_sessions (namespace, (last_occurred_us / 1000) DESC, session_id DESC);
CREATE INDEX recording_events_request
    ON recording_events (namespace, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX recording_events_operation
    ON recording_events (namespace, operation_id) WHERE operation_id IS NOT NULL;

CREATE VIEW recording_summaries AS
SELECT s.namespace, s.session_id, s.last_occurred_us / 1000 AS updated_ms,
    json_build_object('id', s.session_id, 'title', s.workstream,
        'startedAt', s.first_occurred_us / 1000, 'updatedAt', s.last_occurred_us / 1000,
        'events', c.events, 'toolCalls', c.tools, 'errors', c.errors) AS summary,
    c.events
FROM recording_sessions AS s
CROSS JOIN LATERAL (
    SELECT count(*) AS events, count(*) FILTER (WHERE source = 'mcp') AS tools,
           count(*) FILTER (WHERE status = 'error') AS errors
    FROM recording_events AS e
    WHERE e.namespace = s.namespace AND e.session_id = s.session_id
) AS c;
