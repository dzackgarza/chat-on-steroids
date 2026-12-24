CREATE ROLE recording_sink NOLOGIN;
CREATE ROLE recording_reader NOLOGIN;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

ALTER FUNCTION recording_apply(json, json, json, json) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION recording_remove(text, text[], text[]) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION recording_retain(text, bigint, text[]) SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION recording_apply(json, json, json, json) TO recording_sink;
GRANT EXECUTE ON FUNCTION recording_clean(json), recording_normal(text), recording_pattern(text),
    recording_text(jsonb, jsonb), recording_remove(text, text[], text[]), recording_retain(text, bigint, text[]) TO recording_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO recording_reader;
