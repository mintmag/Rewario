-- Stage 9.5.233: private artifact inspection and staff access audit.
DO $test$
DECLARE v_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='surprise_print_production_artifact_access_events'
      AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Artifact access audit must have RLS enabled.'; END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema='public' AND table_name='surprise_print_production_artifact_access_events'
      AND grantee IN ('anon','authenticated','service_role')
      AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
  ) THEN RAISE EXCEPTION 'Direct access to artifact access audit must remain revoked.'; END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.inspect_physical_card_production_artifact(uuid,uuid,text)'::regprocedure
  ) INTO v_definition;
  IF v_definition NOT LIKE '%view_physical_card_production_artifacts%'
    OR v_definition NOT LIKE '%metadata_viewed%'
    OR v_definition NOT LIKE '%pdf_download_available%'
    OR v_definition NOT LIKE '%FOR SHARE%'
  THEN RAISE EXCEPTION 'Artifact inspection must authorise, audit and return restricted metadata.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='fulfilment_manager'
      AND permission_key='view_physical_card_production_artifacts'
  ) THEN RAISE EXCEPTION 'Fulfilment managers require the explicit artifact metadata permission.'; END IF;
END;
$test$;
