SELECT d.*
FROM (
    (
        SELECT sequence FROM recording_events
        WHERE $3::bigint IS NULL AND namespace = $1::text AND session_id = $2::text
          AND sequence < coalesce($4::bigint, 9223372036854775807)
          AND ($5::text[] IS NULL OR kind = ANY ($5::text[]) OR failed AND 'errors' = ANY ($5::text[]))
        ORDER BY sequence DESC LIMIT $6::integer
    ) UNION ALL (
        SELECT sequence FROM recording_events
        WHERE sequence >= $3::bigint AND namespace = $1::text AND session_id = $2::text
          AND ($5::text[] IS NULL OR kind = ANY ($5::text[]) OR failed AND 'errors' = ANY ($5::text[]))
        ORDER BY sequence LIMIT $6::integer
    )
) AS e
JOIN recording_details AS d ON d.namespace = $1::text AND d.session_id = $2::text
    AND d.sequence = e.sequence
ORDER BY d.occurred_us, d.place
