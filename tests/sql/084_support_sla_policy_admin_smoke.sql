-- Stage 9.5.190 support SLA policy administration security contract.
DO $$
BEGIN
 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname='support_sla_policy_requests' AND c.relrowsecurity
 ) THEN RAISE EXCEPTION 'Support SLA policy idempotency ledger must have RLS enabled.'; END IF;

 IF has_table_privilege('anon','public.support_sla_policy_requests','SELECT')
  OR has_table_privilege('authenticated','public.support_sla_policy_requests','SELECT')
  OR has_table_privilege('service_role','public.support_sla_policy_requests','INSERT') THEN
  RAISE EXCEPTION 'Support SLA policy idempotency ledger has unsafe direct access.';
 END IF;

 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='admin_support_sla_policy_manage_atomic'
   AND p.prosecdef=TRUE AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
 ) THEN RAISE EXCEPTION 'Support SLA policy RPC must be SECURITY DEFINER with empty search_path.'; END IF;

 IF pg_catalog.has_function_privilege('anon',
  'public.admin_support_sla_policy_manage_atomic(uuid,uuid,text,text,uuid,text,text,text,text,text,text,text,integer,integer,boolean,text)','EXECUTE')
 OR pg_catalog.has_function_privilege('authenticated',
  'public.admin_support_sla_policy_manage_atomic(uuid,uuid,text,text,uuid,text,text,text,text,text,text,text,integer,integer,boolean,text)','EXECUTE')
 OR NOT pg_catalog.has_function_privilege('service_role',
  'public.admin_support_sla_policy_manage_atomic(uuid,uuid,text,text,uuid,text,text,text,text,text,text,text,integer,integer,boolean,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Support SLA policy RPC execution grants are incorrect.';
 END IF;
END $$;
