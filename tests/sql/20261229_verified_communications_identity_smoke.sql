-- Stage 9.5.267 verified communications identity-link security smoke.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.communication_identity_link_events') IS NULL THEN
    RAISE EXCEPTION 'Communications identity-link audit table is missing.';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.communication_identity_link_events'::regclass) THEN
    RAISE EXCEPTION 'Identity-link audit table must enable RLS.';
  END IF;
  IF has_table_privilege('anon','public.communication_identity_link_events','SELECT')
    OR has_table_privilege('authenticated','public.communication_identity_link_events','SELECT')
    OR has_table_privilege('authenticated','public.communication_identity_link_events','INSERT') THEN
    RAISE EXCEPTION 'Browser roles must not access identity-link audit records.';
  END IF;
  IF has_function_privilege('anon','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.admin_match_communication_customer_atomic(uuid,uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Identity matching RPC must be service-role-only.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='communication_identity_link_events_append_only' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Identity-link audit events must be append-only.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='communication_conversations' AND column_name='identity_verified_at') THEN
    RAISE EXCEPTION 'Conversation identity verification evidence is missing.';
  END IF;
END $$;
ROLLBACK;
