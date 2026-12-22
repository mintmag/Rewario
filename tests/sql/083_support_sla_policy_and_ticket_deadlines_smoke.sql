-- Stage 9.5.189 support SLA schema, RLS and trigger contract.
DO $$
BEGIN
  IF to_regclass('public.support_sla_policies') IS NULL
     OR to_regclass('public.support_ticket_sla') IS NULL THEN
    RAISE EXCEPTION 'Support SLA policy or ticket snapshot table is missing.';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_sla_policies'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_sla'::regclass) THEN
    RAISE EXCEPTION 'Support SLA tables must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.support_sla_policies','SELECT')
     OR has_table_privilege('authenticated','public.support_sla_policies','SELECT')
     OR has_table_privilege('anon','public.support_ticket_sla','SELECT')
     OR has_table_privilege('authenticated','public.support_ticket_sla','SELECT')
     OR has_table_privilege('service_role','public.support_sla_policies','INSERT')
     OR has_table_privilege('service_role','public.support_ticket_sla','INSERT') THEN
    RAISE EXCEPTION 'Support SLA tables expose unsafe direct access.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid='public.support_tickets'::regclass
      AND tgname='apply_support_ticket_sla_on_create'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid='public.support_tickets'::regclass
      AND tgname='apply_support_ticket_sla_on_milestone'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Support SLA ticket snapshot/milestone triggers are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='apply_support_ticket_sla_snapshot'
      AND p.prosecdef=TRUE
      AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Support SLA trigger function must be SECURITY DEFINER with empty search_path.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.support_sla_policies'::regclass
      AND conname='support_sla_policy_scope_valid'
  ) THEN
    RAISE EXCEPTION 'Support SLA policy regional-scope validation is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid='public.support_ticket_sla'::regclass
      AND attname='first_response_due_at' AND NOT attisdropped
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid='public.support_ticket_sla'::regclass
      AND attname='resolution_due_at' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Support SLA response and resolution deadlines are missing.';
  END IF;
END $$;
