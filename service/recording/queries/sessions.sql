SELECT v.*, (
    SELECT json_object_agg(m.kind, m.count)
    FROM (
        SELECT 'title' AS kind, 1 AS count
        WHERE recording_normal(v.title) LIKE recording_pattern($2::text)
        UNION ALL
        SELECT 'workstream', 1
        WHERE v.title <> v.workstream
          AND recording_normal(v.workstream) LIKE recording_pattern($2::text)
        UNION ALL
        SELECT 'conversation', count(*) FROM recording_events AS e
        WHERE e.namespace = v.namespace AND e.session_id = v.session_id
          AND e.conversation_id = $2::text
        HAVING count(*) > 0
        UNION ALL
        SELECT e.kind, count(*) FROM recording_events AS e
        WHERE e.namespace = v.namespace AND e.session_id = v.session_id AND e.tool <> 'session'
          AND e.search LIKE recording_pattern($2::text)
        GROUP BY e.kind
        UNION ALL
        SELECT 'errors', count(*) FROM recording_events AS e
        WHERE e.namespace = v.namespace AND e.session_id = v.session_id AND e.tool <> 'session'
          AND e.failed AND e.search LIKE recording_pattern($2::text)
        HAVING count(*) > 0
    ) AS m
) AS matches, (
    SELECT json_build_array(e.occurred_us, coalesce(e.origin, e.sequence))
    FROM recording_events AS e
    WHERE e.namespace = v.namespace AND e.session_id = v.session_id AND e.tool <> 'session'
      AND (e.kind <> 'sends' OR e.failed) AND e.search LIKE recording_pattern($2::text)
    ORDER BY e.occurred_us DESC, coalesce(e.origin, e.sequence) DESC LIMIT 1
) AS anchor
FROM recording_summaries AS v
WHERE v.namespace = $1::text
  AND ($2::text IS NULL OR recording_normal(v.title) LIKE recording_pattern($2::text)
    OR recording_normal(v.workstream) LIKE recording_pattern($2::text)
    OR v.session_id IN (
        SELECT e.session_id FROM recording_events AS e
        WHERE e.namespace = $1::text AND e.tool <> 'session'
          AND e.search LIKE recording_pattern($2::text)
        UNION ALL
        SELECT e.session_id FROM recording_events AS e
        WHERE e.namespace = $1::text AND e.conversation_id = $2::text
    ))
  AND ($3::text IS NULL OR v.session_id IN (
        SELECT e.session_id FROM recording_events AS e
        WHERE e.namespace = $1::text AND e.conversation_id = $3::text
    ))
  AND ($4::text IS NULL OR v.workstream = $4::text)
  AND ($5::bigint IS NULL OR (v.last_occurred_us / 1000, v.session_id) < ($5::bigint, $6::text))
ORDER BY v.last_occurred_us / 1000 DESC, v.session_id DESC
LIMIT $7::integer
