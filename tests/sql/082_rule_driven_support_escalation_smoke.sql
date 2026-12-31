-- Stage 9.5.188 rule-driven escalation security and RPC contract.
DO $$
BEGIN
  IF to_regclass('public.support_ticket_escalation_requests') IS NULL THEN
    RAISE EXCEPTION 'Support escalation idempotency table is missing.';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.support_ticket_escalation_requests'::regclass) THEN
    RAISE EXCEPTION 'Support escalation request table must have RLS enabled.';
  END IF;
  IF has_table_privilege('anon','public.support_ticket_escalation_requests','SELECT')
     OR has_table_privilege('authenticated','public.support_ticket_escalation_requests','SELECT')
     OR has_table_privilege('service_role','public.support_ticket_escalation_requests','INSERT') THEN
    RAISE EXCEPTION 'Support escalation request table has an unsafe direct privilege.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='admin_support_ticket_escalate_atomic'
      AND p.prosecdef=TRUE
      AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Support escalation RPC must be SECURITY DEFINER with empty search_path.';
  END IF;
  IF pg_catalog.has_function_privilege('anon',
    'public.admin_support_ticket_escalate_atomic(uuid,uuid,timestamp with time zone,uuid,text,text,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated',
    'public.admin_support_ticket_escalate_atomic(uuid,uuid,timestamp with time zone,uuid,text,text,text)','EXECUTE')
    OR NOT pg_catalog.has_function_privilege('service_role',
    'public.admin_support_ticket_escalate_atomic(uuid,uuid,timestamp with time zone,uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Support escalation RPC privileges are incorrect.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.support_escalation_rules'::regclass
      AND conname='support_escalation_target_valid') THEN
    RAISE EXCEPTION 'Existing escalation destination validation must remain intact.';
  END IF;
END $$;
