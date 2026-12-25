-- Stage 9.5.196 — staff-only SLA breach notification contract smoke test.
DO $$
DECLARE v_enabled_policies INTEGER; v_function_def TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='support_sla_notification_policies' AND c.relrowsecurity=TRUE)
  THEN RAISE EXCEPTION 'SLA notification policy table must have RLS enabled.'; END IF;
  SELECT count(*) INTO v_enabled_policies FROM public.support_sla_notification_policies
  WHERE event_type IN ('sla_first_response_breached','sla_resolution_breached') AND is_enabled
    AND notify_assigned_staff AND notify_team_leads AND notify_global_super_admins;
  IF v_enabled_policies<>2 THEN RAISE EXCEPTION 'Both SLA breach policies must default to enabled staff oversight; found %.',v_enabled_policies; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.notification_inbox'::REGCLASS
    AND attname='source_event_id' AND NOT attisdropped) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index WHERE indexrelid='public.idx_notification_inbox_source_event_recipient'::REGCLASS AND indisunique)
  THEN RAISE EXCEPTION 'Notification inbox is missing its source-event idempotency key.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.support_ticket_events'::REGCLASS
    AND tgname='notify_support_sla_breach_staff_only' AND NOT tgisinternal)
  THEN RAISE EXCEPTION 'SLA breach notification trigger is missing.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='notify_support_sla_breach_staff_only' AND p.prosecdef
      AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%')
  THEN RAISE EXCEPTION 'SLA notification trigger function must be SECURITY DEFINER with an empty search_path.'; END IF;
  IF pg_catalog.has_function_privilege('anon','public.notify_support_sla_breach_staff_only()','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.notify_support_sla_breach_staff_only()','EXECUTE')
  THEN RAISE EXCEPTION 'SLA notification trigger function must not be directly executable by client roles.'; END IF;
  v_function_def:=pg_catalog.pg_get_functiondef('public.notify_support_sla_breach_staff_only()'::REGPROCEDURE);
  IF v_function_def NOT LIKE '%regional_support_team_members%' OR v_function_def NOT LIKE '%user_roles%'
     OR v_function_def NOT LIKE '%support_ticket_assignments%' OR v_function_def NOT LIKE '%ON CONFLICT%'
  THEN RAISE EXCEPTION 'SLA notification recipient or idempotency contract is incomplete.'; END IF;
  IF v_function_def LIKE '%v_ticket.user_id%' OR v_function_def LIKE '%SELECT t.user_id%'
  THEN RAISE EXCEPTION 'SLA notification recipient selection must not target ticket customers.'; END IF;
  RAISE NOTICE 'Stage 9.5.196 passed: staff-only SLA notifications, policy defaults, idempotent inbox writes and trigger security.';
END $$;
