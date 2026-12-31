-- Stage 9.5.192 scheduled support SLA monitor security contract.
DO $$
BEGIN
 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname='support_sla_monitor_runs'
   AND c.relrowsecurity=TRUE
 ) THEN RAISE EXCEPTION 'SLA monitor run ledger must have RLS enabled.'; END IF;
 IF pg_catalog.has_table_privilege('anon','public.support_sla_monitor_runs','SELECT')
  OR pg_catalog.has_table_privilege('authenticated','public.support_sla_monitor_runs','SELECT')
  OR NOT pg_catalog.has_table_privilege('service_role','public.support_sla_monitor_runs','SELECT') THEN
  RAISE EXCEPTION 'SLA monitor run ledger table grants are incorrect.';
 END IF;
 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='system_support_sla_breach_sweep_atomic'
   AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
 ) THEN RAISE EXCEPTION 'System SLA monitor RPC must be SECURITY DEFINER with empty search_path.'; END IF;
 IF pg_catalog.has_function_privilege('anon','public.system_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE')
  OR pg_catalog.has_function_privilege('authenticated','public.system_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE')
  OR NOT pg_catalog.has_function_privilege('service_role','public.system_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'System SLA monitor RPC execution grants are incorrect.';
 END IF;
END $$;
