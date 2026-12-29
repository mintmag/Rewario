-- Stage 9.5.266 communications assignment schema and privilege smoke test.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.communication_conversation_assignments') IS NULL
    OR to_regclass('public.communication_conversation_assignment_events') IS NULL THEN
    RAISE EXCEPTION 'Communications assignment tables are missing.';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.communication_conversation_assignments'::regclass)
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.communication_conversation_assignment_events'::regclass) THEN
    RAISE EXCEPTION 'Communications assignment tables must enable RLS.';
  END IF;
  IF has_table_privilege('anon','public.communication_conversation_assignments','SELECT')
    OR has_table_privilege('authenticated','public.communication_conversation_assignments','SELECT')
    OR has_table_privilege('authenticated','public.communication_conversation_assignment_events','INSERT') THEN
    RAISE EXCEPTION 'Browser roles must not directly access routing records.';
  END IF;
  IF has_function_privilege('anon','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.admin_communication_conversation_assign_atomic(uuid,uuid,uuid,uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Conversation assignment RPC must be service-role-only.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='uq_communication_conversation_active_assignment') THEN
    RAISE EXCEPTION 'A conversation must have at most one active team assignment.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='communication_assignment_events_append_only' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Communication assignment audit events must be append-only.';
  END IF;
END $$;
ROLLBACK;
