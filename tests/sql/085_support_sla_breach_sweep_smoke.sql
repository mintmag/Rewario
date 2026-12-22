-- Stage 9.5.191 support SLA breach sweep security contract.
DO $$
BEGIN
 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='admin_support_sla_breach_sweep_atomic'
   AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
 ) THEN RAISE EXCEPTION 'Support SLA breach sweep must be SECURITY DEFINER with empty search_path.'; END IF;
 IF pg_catalog.has_function_privilege('anon','public.admin_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE')
  OR pg_catalog.has_function_privilege('authenticated','public.admin_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE')
  OR NOT pg_catalog.has_function_privilege('service_role','public.admin_support_sla_breach_sweep_atomic(uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Support SLA breach sweep RPC execution grants are incorrect.';
 END IF;
END $$;
