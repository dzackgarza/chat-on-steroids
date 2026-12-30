WITH nearest AS (
    (
        SELECT id, occurred_us, coalesce(origin, sequence) AS place,
               CASE WHEN kind IN ('user', 'assistant') THEN characters
                   ELSE least(characters, 600) + 30 END AS weight
        FROM recording_events
        WHERE NOT $10::boolean AND namespace = $1::text AND session_id = $2::text
          AND tool <> 'session' AND sequence > $3::bigint AND sequence <= $4::bigint
          AND (kind = ANY ($5::text[]) OR failed AND 'errors' = ANY ($5::text[]))
          AND ($6::bigint IS NULL
            OR (occurred_us, coalesce(origin, sequence)) >= ($6::bigint, $7::bigint))
          AND ($8::bigint IS NULL
            OR (occurred_us, coalesce(origin, sequence)) < ($8::bigint, $9::bigint))
        ORDER BY occurred_us, coalesce(origin, sequence)
        LIMIT $11::integer
    ) UNION ALL (
        SELECT id, occurred_us, coalesce(origin, sequence) AS place,
               CASE WHEN kind IN ('user', 'assistant') THEN characters
                   ELSE least(characters, 600) + 30 END AS weight
        FROM recording_events
        WHERE $10::boolean AND namespace = $1::text AND session_id = $2::text
          AND tool <> 'session' AND sequence > $3::bigint AND sequence <= $4::bigint
          AND (kind = ANY ($5::text[]) OR failed AND 'errors' = ANY ($5::text[]))
          AND ($6::bigint IS NULL
            OR (occurred_us, coalesce(origin, sequence)) >= ($6::bigint, $7::bigint))
          AND ($8::bigint IS NULL
            OR (occurred_us, coalesce(origin, sequence)) < ($8::bigint, $9::bigint))
        ORDER BY occurred_us DESC, coalesce(origin, sequence) DESC
        LIMIT $11::integer
    )
), ranked AS (
    SELECT *, count(*) OVER () AS found, row_number() OVER nearer AS position,
           sum(weight) OVER nearer - weight AS preceding
    FROM nearest
    WINDOW nearer AS (ORDER BY
        CASE WHEN $10::boolean THEN -occurred_us ELSE occurred_us END,
        CASE WHEN $10::boolean THEN -place ELSE place END
        ROWS UNBOUNDED PRECEDING)
)
SELECT r.occurred_us, r.place, e.kind, e.tool, e.status, e.duration_ms, e.message_id, e.final,
       r.position < r.found AS more,
       CASE
           WHEN e.kind IN ('user', 'assistant') THEN e.result -> 'text'
           WHEN e.kind = 'sends' THEN e.result -> 'outcome'
           ELSE to_json(left(coalesce(
               recording_clean(e.args) ->> 'cmd', recording_clean(e.args)::text
           ), 2400))
       END AS body
FROM ranked AS r
JOIN recording_events AS e ON e.namespace = $1::text AND e.id = r.id
WHERE r.preceding < 15000
ORDER BY r.position
