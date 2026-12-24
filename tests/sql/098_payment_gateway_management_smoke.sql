BEGIN;
DO $$
DECLARE
  v_function regprocedure;
BEGIN
  IF to_regclass('public.payment_provider_routing_audit') IS NULL THEN
    RAISE EXCEPTION 'Payment provider routing audit table is missing.';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.payment_provider_routing_audit'::regclass) THEN
    RAISE EXCEPTION 'Payment provider routing audit RLS is disabled.';
  END IF;
  IF has_table_privilege('anon','public.payment_provider_routing_audit','SELECT')
     OR has_table_privilege('authenticated','public.payment_provider_routing_audit','SELECT')
     OR has_table_privilege('anon','public.payment_provider_routing_audit','INSERT')
     OR has_table_privilege('authenticated','public.payment_provider_routing_audit','INSERT') THEN
    RAISE EXCEPTION 'Client roles can access payment provider routing audit.';
  END IF;
  v_function := to_regprocedure('public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)');
  IF v_function IS NULL THEN RAISE EXCEPTION 'Atomic primary route switch function is missing.'; END IF;
  IF has_function_privilege('anon',v_function,'EXECUTE')
     OR has_function_privilege('authenticated',v_function,'EXECUTE') THEN
    RAISE EXCEPTION 'Client roles can execute primary route switch function.';
  END IF;
  IF NOT has_function_privilege('service_role',v_function,'EXECUTE') THEN
    RAISE EXCEPTION 'Service role cannot execute primary route switch function.';
  END IF;
END $$;
ROLLBACK;
