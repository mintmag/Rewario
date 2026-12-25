-- Stage 9.5.234: verify actual private PDF bytes and quarantine mismatches.
-- Run only after a clean ordered application of all 103 repository migrations.
DO $test$
DECLARE v_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='surprise_print_production_artifact_integrity_events'
      AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Artifact integrity event ledger must have RLS enabled.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='surprise_print_production_artifact_integrity_state'
      AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Artifact integrity state must have RLS enabled.'; END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema='public'
      AND table_name IN ('surprise_print_production_artifact_integrity_events','surprise_print_production_artifact_integrity_state')
      AND grantee IN ('anon','authenticated','service_role')
      AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
  ) THEN RAISE EXCEPTION 'Direct integrity state or event access must remain revoked.'; END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.record_physical_card_production_artifact_integrity_check(uuid,uuid,text,text)'::regprocedure
  ) INTO v_definition;
  IF v_definition NOT LIKE '%verify_physical_card_production_artifacts%'
    OR v_definition NOT LIKE '%quarantined%'
    OR v_definition NOT LIKE '%FOR UPDATE%'
    OR v_definition NOT LIKE '%surprise_print_production_artifact_integrity_events%'
  THEN RAISE EXCEPTION 'Integrity RPC must authorise, lock, audit and quarantine digest mismatches.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='fulfilment_manager'
      AND permission_key='verify_physical_card_production_artifacts'
  ) THEN RAISE EXCEPTION 'Fulfilment managers require the explicit integrity verification permission.'; END IF;
END;
$test$;
