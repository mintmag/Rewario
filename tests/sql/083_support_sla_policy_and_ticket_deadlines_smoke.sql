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
  -- Exercise policy matching, immutable deadline calculation and milestone capture.
  DECLARE
    v_policy_id UUID := gen_random_uuid();
    v_ticket_id UUID := gen_random_uuid();
    v_created_at TIMESTAMPTZ := pg_catalog.now();
    v_sla public.support_ticket_sla%ROWTYPE;
  BEGIN
    INSERT INTO public.support_sla_policies(
      id,policy_code,policy_name,country_code,ticket_category,minimum_priority,
      first_response_minutes,resolution_minutes,is_active
    ) VALUES (
      v_policy_id,'sla-smoke-'||pg_catalog.substr(v_policy_id::text,1,8),
      'SLA smoke policy','NG','technical','high',10,60,TRUE
    );

    INSERT INTO public.support_tickets(
      id,ticket_reference,country_code,ticket_category,subject,initial_message,
      priority,ticket_status,created_at,updated_at
    ) VALUES (
      v_ticket_id,'SLA-SMOKE-'||pg_catalog.substr(v_ticket_id::text,1,8),
      'NG','technical','SLA smoke test','Verifying support SLA deadline snapshots.',
      'urgent','open',v_created_at,v_created_at
    );

    SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
    IF NOT FOUND OR v_sla.policy_id<>v_policy_id
       OR v_sla.first_response_due_at<>v_created_at+INTERVAL '10 minutes'
       OR v_sla.resolution_due_at<>v_created_at+INTERVAL '60 minutes' THEN
      RAISE EXCEPTION 'New support ticket did not receive the expected SLA policy snapshot.';
    END IF;

    UPDATE public.support_tickets
    SET first_response_at=v_created_at+INTERVAL '5 minutes',
        resolved_at=v_created_at+INTERVAL '30 minutes'
    WHERE id=v_ticket_id;

    SELECT * INTO v_sla FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
    IF v_sla.first_response_met_at<>v_created_at+INTERVAL '5 minutes'
       OR v_sla.resolution_met_at<>v_created_at+INTERVAL '30 minutes' THEN
      RAISE EXCEPTION 'Support SLA response/resolution milestones were not captured.';
    END IF;

    DELETE FROM public.support_ticket_sla WHERE ticket_id=v_ticket_id;
    DELETE FROM public.support_tickets WHERE id=v_ticket_id;
    DELETE FROM public.support_sla_policies WHERE id=v_policy_id;
  END;
END $;
