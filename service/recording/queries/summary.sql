SELECT * FROM recording_summaries
WHERE namespace = $1::text AND session_id = $2::text
