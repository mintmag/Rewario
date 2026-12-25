DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='pricing_rule_versions' AND c.relrowsecurity) THEN
   RAISE EXCEPTION 'pricing_rule_versions must have RLS enabled';
 END IF;
 IF has_table_privilege('anon','public.pricing_rule_versions','SELECT')
    OR has_table_privilege('authenticated','public.pricing_rule_versions','SELECT')
    OR has_table_privilege('anon','public.pricing_rule_versions','INSERT')
    OR has_table_privilege('authenticated','public.pricing_rule_versions','INSERT') THEN
   RAISE EXCEPTION 'client roles must not access pricing rule history';
 END IF;
 IF NOT has_table_privilege('service_role','public.pricing_rule_versions','SELECT')
    OR NOT has_table_privilege('service_role','public.pricing_rule_versions','INSERT') THEN
   RAISE EXCEPTION 'service role history privileges are missing';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='pricing_rule_versions_no_update' AND NOT tgisinternal)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='pricing_rule_versions_no_truncate' AND NOT tgisinternal) THEN
   RAISE EXCEPTION 'pricing history immutability triggers are missing';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pricing_rule_versions_pricing_rule_id_version_number_key')
    OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pricing_rule_versions_change_request_id_key') THEN
   RAISE EXCEPTION 'pricing history uniqueness constraints are missing';
 END IF;
 IF has_function_privilege('anon','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE') THEN
   RAISE EXCEPTION 'pricing decision RPC execution boundaries are incorrect';
 END IF;
END $$;
SELECT 'pricing_rule_version_history_security_ok' AS smoke_test,true AS passed;
