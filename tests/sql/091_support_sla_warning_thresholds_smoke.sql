-- Stage 9.5.197 — configurable staff-only pre-breach SLA warning contract.
DO $$
DECLARE v_count INTEGER; v_def TEXT;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relname='support_sla_warning_policies' AND c.relrowsecurity) THEN
  RAISE EXCEPTION 'SLA warning policies must have RLS enabled.';
 END IF;
 SELECT count(*) INTO v_count FROM public.support_sla_warning_policies
 WHERE is_enabled AND threshold_minutes>0 AND notify_assigned_staff AND notify_team_leads AND notify_global_super_admins;
 IF v_count<>2 THEN RAISE EXCEPTION 'Both default staff-only SLA warning policies must be configured.'; END IF;
 IF has_table_privilege('anon','public.support_sla_warning_policies','SELECT')
   OR has_table_privilege('authenticated','public.support_sla_warning_policies','SELECT')
   OR has_table_privilege('service_role','public.support_sla_warning_policies','INSERT') THEN
  RAISE EXCEPTION 'SLA warning policy table grants are too broad.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proname='admin_support_sla_warning_sweep_atomic'
    AND p.prosecdef AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%')
 THEN RAISE EXCEPTION 'SLA warning sweep must be SECURITY DEFINER with empty search_path.'; END IF;
 IF has_function_privilege('anon','public.admin_support_sla_warning_sweep_atomic(uuid,text)','EXECUTE')
   OR has_function_privilege('authenticated','public.admin_support_sla_warning_sweep_atomic(uuid,text)','EXECUTE')
   OR NOT has_function_privilege('service_role','public.admin_support_sla_warning_sweep_atomic(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'SLA warning sweep RPC grants are incorrect.'; END IF;
 IF has_function_privilege('anon','public.admin_support_sla_warning_policy_save_atomic(uuid,text,boolean,integer,boolean,boolean,boolean,text)','EXECUTE')
   OR has_function_privilege('authenticated','public.admin_support_sla_warning_policy_save_atomic(uuid,text,boolean,integer,boolean,boolean,boolean,text)','EXECUTE')
 THEN RAISE EXCEPTION 'SLA warning policy save RPC must not be callable by client roles.'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.support_ticket_events'::regclass
   AND tgname='notify_support_sla_warning_staff_only' AND NOT tgisinternal)
 THEN RAISE EXCEPTION 'SLA warning staff notification trigger is missing.'; END IF;
 v_def:=pg_catalog.pg_get_functiondef('public.notify_support_sla_warning_staff_only()'::REGPROCEDURE);
 IF v_def NOT LIKE '%regional_support_team_members%' OR v_def NOT LIKE '%user_roles%'
   OR v_def NOT LIKE '%support_ticket_assignments%' OR v_def NOT LIKE '%ON CONFLICT%'
   OR v_def LIKE '%v_ticket.user_id%' OR v_def LIKE '%SELECT t.user_id%' THEN
  RAISE EXCEPTION 'SLA warning recipient selection or idempotency contract is incomplete.';
 END IF;
 RAISE NOTICE 'Stage 9.5.197 passed: private configurable thresholds, bounded warning sweep and staff-only idempotent notifications.';
END $$;
