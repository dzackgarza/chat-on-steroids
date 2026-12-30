SELECT a.content, a.size, (
    SELECT r.mime FROM recording_references AS r
    WHERE r.namespace = a.namespace AND r.digest = a.digest
    ORDER BY r.event_id, r.position LIMIT 1
) AS mime
FROM recording_assets AS a
WHERE a.namespace = $1::text AND a.digest = $2::text
