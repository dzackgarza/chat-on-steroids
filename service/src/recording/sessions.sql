WITH page AS (
    SELECT session_id, updated_ms, summary
    FROM recording_summaries
    WHERE namespace = $1 AND ($2::bigint IS NULL OR (updated_ms, session_id) < ($2, $3))
    ORDER BY updated_ms DESC, session_id DESC
    LIMIT ($4::bigint + 1)
), items AS (
    SELECT * FROM page ORDER BY updated_ms DESC, session_id DESC LIMIT $4
)
SELECT json_build_object(
    'sessions', COALESCE(json_agg(summary ORDER BY updated_ms DESC, session_id DESC), '[]'),
    'total', (SELECT count(*) FROM recording_sessions WHERE namespace = $1),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > $4 THEN
        (SELECT json_build_object('updatedAt',updated_ms,'id',session_id)
         FROM items ORDER BY updated_ms, session_id LIMIT 1) END
)::text
FROM items
