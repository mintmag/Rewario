BEGIN;
DO $$
DECLARE
  v_primary regprocedure;
  v_enabled regprocedure;
  v_register regprocedure;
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
  v_primary := to_regprocedure('public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamp with time zone)');
  v_enabled := to_regprocedure('public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamp with time zone)');
  v_register := to_regprocedure('public.admin_register_payment_gateway_route(uuid,text,text,text,uuid,text,text,text,text,text)');
  IF v_primary IS NULL OR v_enabled IS NULL OR v_register IS NULL THEN
    RAISE EXCEPTION 'Payment gateway administration functions are missing.';
  END IF;
  IF has_function_privilege('anon',v_primary,'EXECUTE')
     OR has_function_privilege('authenticated',v_primary,'EXECUTE')
     OR has_function_privilege('anon',v_enabled,'EXECUTE')
     OR has_function_privilege('authenticated',v_enabled,'EXECUTE')
     OR has_function_privilege('anon',v_register,'EXECUTE')
     OR has_function_privilege('authenticated',v_register,'EXECUTE') THEN
    RAISE EXCEPTION 'Client roles can execute privileged payment route functions.';
  END IF;
  IF NOT has_function_privilege('service_role',v_primary,'EXECUTE')
     OR NOT has_function_privilege('service_role',v_enabled,'EXECUTE')
     OR NOT has_function_privilege('service_role',v_register,'EXECUTE') THEN
    RAISE EXCEPTION 'Service role cannot execute payment gateway administration functions.';
  END IF;
  IF has_table_privilege('service_role','public.payment_provider_routing_audit','UPDATE')
     OR has_table_privilege('service_role','public.payment_provider_routing_audit','DELETE') THEN
    RAISE EXCEPTION 'Service role can mutate append-only payment gateway audit rows.';
  END IF;
END $;
ROLLBACK;
