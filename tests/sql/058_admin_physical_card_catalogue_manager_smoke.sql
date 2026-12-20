-- Stage 9.5.89: physical-card catalogue governance contract.
DO $test$
DECLARE
  v_permission_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.permissions
    WHERE permission_key = 'manage_physical_card_catalogue'
  ) THEN
    RAISE EXCEPTION 'Physical-card catalogue permission is missing.';
  END IF;

  SELECT pg_catalog.count(*) INTO v_permission_count
  FROM public.role_permissions
  WHERE permission_key = 'manage_physical_card_catalogue'
    AND role_key = 'super_admin';
  IF v_permission_count <> 1 THEN
    RAISE EXCEPTION 'Physical-card catalogue permission must be assigned to super_admin.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE permission_key = 'manage_physical_card_catalogue'
      AND role_key <> 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Physical-card catalogue permission was granted to an unintended role.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_specifications
    WHERE production_ready IS DISTINCT FROM FALSE
       OR production_ready_by IS NOT NULL
       OR production_ready_at IS NOT NULL
       OR production_readiness_note IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Print specifications must remain unverified by default.';
  END IF;

  IF pg_catalog.has_table_privilege('anon','public.physical_card_catalogue_admin_events','SELECT')
     OR pg_catalog.has_table_privilege('authenticated','public.physical_card_catalogue_admin_events','SELECT')
     OR pg_catalog.has_table_privilege('anon','public.physical_card_catalogue_admin_events','INSERT')
     OR pg_catalog.has_table_privilege('authenticated','public.physical_card_catalogue_admin_events','INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role','public.physical_card_catalogue_admin_events','INSERT') THEN
    RAISE EXCEPTION 'Physical-card catalogue audit table has unsafe API-role privileges.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Atomic catalogue action RPC has unsafe execution privileges.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.surprise_print_specifications'::regclass
      AND conname = 'surprise_print_specifications_production_readiness_check'
  ) THEN
    RAISE EXCEPTION 'Production readiness attestation constraint is missing.';
  END IF;

  IF pg_catalog.has_table_privilege('anon','public.surprise_print_specifications','SELECT')
     OR pg_catalog.has_table_privilege('authenticated','public.surprise_print_specifications','SELECT')
     OR pg_catalog.has_table_privilege('anon','public.surprise_print_options','SELECT')
     OR pg_catalog.has_table_privilege('authenticated','public.surprise_print_options','SELECT') THEN
    RAISE EXCEPTION 'Customer roles must not read internal print tables directly.';
  END IF;
END;
$test$;
