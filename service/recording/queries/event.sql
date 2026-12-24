SELECT * FROM recording_details
WHERE namespace = $1::text AND session_id = $2::text AND place = $3::bigint
