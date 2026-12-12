CREATE TABLE recording_sessions (
    namespace text NOT NULL,
    session_id text NOT NULL DEFAULT gen_random_uuid()::text,
    workstream text NOT NULL,
    first_occurred_us bigint NOT NULL,
    last_occurred_us bigint NOT NULL,
    PRIMARY KEY (namespace, session_id),
    UNIQUE (namespace, workstream),
    UNIQUE (namespace, session_id, workstream)
);

CREATE TABLE recording_events (
    namespace text NOT NULL,
    id text NOT NULL,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    session_id text,
    workstream text,
    occurred_us bigint NOT NULL,
    source text NOT NULL CHECK (source IN ('mcp', 'terminal', 'conversation')),
    tool text NOT NULL,
    claim_id bigint,
    request_id text,
    operation_id text,
    terminal_id bigint,
    status text NOT NULL,
    duration_ms bigint NOT NULL,
    args json NOT NULL,
    result json NOT NULL,
    PRIMARY KEY (namespace, id),
    CHECK ((session_id IS NULL) = (workstream IS NULL)),
    FOREIGN KEY (namespace, session_id, workstream)
        REFERENCES recording_sessions (namespace, session_id, workstream)
);

CREATE UNIQUE INDEX recording_events_session_sequence
    ON recording_events (namespace, session_id, sequence);

CREATE INDEX recording_events_chronology
    ON recording_events (namespace, session_id, occurred_us, id);
