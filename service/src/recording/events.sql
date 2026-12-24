WITH page AS (
    (SELECT * FROM recording_events
     WHERE namespace = $1 AND session_id = $2 AND $3::bigint IS NULL
     ORDER BY sequence DESC LIMIT $4)
    UNION ALL
    (SELECT * FROM recording_events
     WHERE namespace = $1 AND session_id = $2 AND sequence >= $3
     ORDER BY sequence LIMIT $4)
)
SELECT json_build_object(
    'summary', s.summary, 'total', s.events,
    'events', COALESCE((SELECT json_agg(page ORDER BY sequence) FROM page), '[]'),
    'nextFrom', COALESCE((SELECT max(sequence) + 1 FROM page), $3, 0)
)::text
FROM recording_summaries AS s
WHERE namespace = $1 AND session_id = $2
