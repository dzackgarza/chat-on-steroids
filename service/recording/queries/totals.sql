SELECT count(*) AS total, (
    SELECT session_id FROM recording_sessions
    WHERE namespace = $1::text AND ended_us IS DISTINCT FROM last_occurred_us
    ORDER BY last_occurred_us / 1000 DESC, session_id DESC LIMIT 1
) AS active
FROM recording_sessions WHERE namespace = $1::text
