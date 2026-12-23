-- Stage 9.5.209 — audited partner service availability controls.
DO $test$
DECLARE
  v_oid oid;
  v_definition text;
BEGIN
  IF to_regclass('public.partner_service_admin_action_requests') IS NULL THEN
    RAISE EXCEPTION 'Partner service action idempotency table is missing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid='public.partner_service_admin_action_requests'::regclass AND relrowsecurity
  ) THEN RAISE EXCEPTION 'Partner service action requests must have RLS enabled.'; END IF;
  IF has_table_privilege('anon','public.partner_service_admin_action_requests','SELECT')
    OR has_table_privilege('authenticated','public.partner_service_admin_action_requests','SELECT')
    OR has_table_privilege('service_role','public.partner_service_admin_action_requests','INSERT') THEN
    RAISE EXCEPTION 'Partner service idempotency records must remain private and RPC-controlled.';
  END IF;
  v_oid:='public.admin_partner_service_availability_action_atomic(uuid,text,uuid,text,text,timestamp with time zone,uuid,text,text)'::regprocedure::oid;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid=v_oid AND prosecdef
    AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%') THEN
    RAISE EXCEPTION 'Partner service action RPC must be SECURITY DEFINER with empty search_path.';
  END IF;
  IF has_function_privilege('anon',v_oid,'EXECUTE')
    OR has_function_privilege('authenticated',v_oid,'EXECUTE')
    OR NOT has_function_privilege('service_role',v_oid,'EXECUTE') THEN
    RAISE EXCEPTION 'Partner service action RPC execution grants are incorrect.';
  END IF;
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  IF v_definition NOT LIKE '%manage_partner_services%'
    OR v_definition NOT LIKE '%partner_service_offers%'
    OR v_definition NOT LIKE '%partner_service_integrations%'
    OR v_definition NOT LIKE '%audit_logs%'
    OR v_definition NOT LIKE '%administrative_activity_logs%'
    OR v_definition NOT LIKE '%p_expected_updated_at%'
    OR v_definition NOT LIKE '%p_idempotency_key%' THEN
    RAISE EXCEPTION 'Partner service action RPC is missing authorization, concurrency, idempotency or audit controls.';
  END IF;
END;
$test$;
