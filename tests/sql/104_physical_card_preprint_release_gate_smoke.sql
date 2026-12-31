-- Stage 9.5.235: final transactional pre-print eligibility gate.
-- Run only after a clean ordered application of all 104 repository migrations.
DO $test$
DECLARE v_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='surprise_print_preprint_gate_events'
      AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Pre-print gate event ledger must have RLS enabled.'; END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema='public' AND table_name='surprise_print_preprint_gate_events'
      AND grantee IN ('anon','authenticated','service_role')
      AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
  ) THEN RAISE EXCEPTION 'Pre-print gate event ledger must remain private.'; END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.run_physical_card_preprint_gate(uuid,uuid,text)'::regprocedure
  ) INTO v_definition;
  IF v_definition NOT LIKE '%run_physical_card_preprint_gate%'
    OR v_definition NOT LIKE '%integrity_status%'
    OR v_definition NOT LIKE '%quarantined%'
    OR v_definition NOT LIKE '%sender_review_status%'
    OR v_definition NOT LIKE '%production_review_status%'
    OR v_definition NOT LIKE '%is_temporarily_unavailable%'
    OR v_definition NOT LIKE '%FOR UPDATE%'
    OR v_definition NOT LIKE '%dispatch_authorized%'
  THEN RAISE EXCEPTION 'Pre-print gate must authorise staff, lock and recheck all release conditions.'; END IF;

  IF has_function_privilege('anon','public.run_physical_card_preprint_gate(uuid,uuid,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.run_physical_card_preprint_gate(uuid,uuid,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.run_physical_card_preprint_gate(uuid,uuid,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Pre-print gate RPC must be service-role-only.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='fulfilment_manager' AND permission_key='run_physical_card_preprint_gate'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='super_admin' AND permission_key='run_physical_card_preprint_gate'
  ) THEN RAISE EXCEPTION 'Super Admin and fulfilment manager permissions are required.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_print_preprint_gate_events'
      AND column_name='dispatch_authorized'
  ) THEN RAISE EXCEPTION 'The gate must persist an explicit non-dispatch result.'; END IF;
END;
$test$;
