DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='pricing_rule_revision_requests' AND c.relrowsecurity) THEN RAISE EXCEPTION 'revision request RLS missing'; END IF;
 IF has_table_privilege('anon','public.pricing_rule_revision_requests','SELECT') OR has_table_privilege('authenticated','public.pricing_rule_revision_requests','SELECT')
 OR has_table_privilege('anon','public.pricing_rule_revision_requests','INSERT') OR has_table_privilege('authenticated','public.pricing_rule_revision_requests','INSERT') THEN RAISE EXCEPTION 'client access to revision queue is forbidden'; END IF;
 IF NOT has_table_privilege('service_role','public.pricing_rule_revision_requests','SELECT') OR NOT has_table_privilege('service_role','public.pricing_rule_revision_requests','INSERT') OR NOT has_table_privilege('service_role','public.pricing_rule_revision_requests','UPDATE') THEN RAISE EXCEPTION 'service role revision privileges missing'; END IF;
 IF has_function_privilege('anon','public.submit_pricing_rule_revision(uuid,uuid,jsonb)','EXECUTE') OR has_function_privilege('authenticated','public.submit_pricing_rule_revision(uuid,uuid,jsonb)','EXECUTE') OR NOT has_function_privilege('service_role','public.submit_pricing_rule_revision(uuid,uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'revision submit RPC grants incorrect'; END IF;
 IF has_function_privilege('anon','public.decide_pricing_rule_revision(uuid,uuid,text,text)','EXECUTE') OR has_function_privilege('authenticated','public.decide_pricing_rule_revision(uuid,uuid,text,text)','EXECUTE') OR NOT has_function_privilege('service_role','public.decide_pricing_rule_revision(uuid,uuid,text,text)','EXECUTE') THEN RAISE EXCEPTION 'revision decision RPC grants incorrect'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE indexname='idx_pricing_rule_one_pending_revision') THEN RAISE EXCEPTION 'one-pending-revision guard missing'; END IF;
END $$;
SELECT 'pricing_rule_revision_maker_checker_security_ok' AS smoke_test,true AS passed;
