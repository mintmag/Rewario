-- Stage 9.5.271 — private WhatsApp preference, ordering and suppression schema smoke test.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid='public.communication_whatsapp_preferences'::regclass AND relrowsecurity) THEN
    RAISE EXCEPTION 'WhatsApp preferences must have RLS enabled.';
  END IF;
  IF has_table_privilege('anon','public.communication_whatsapp_preferences','SELECT')
     OR has_table_privilege('authenticated','public.communication_whatsapp_preferences','SELECT')
     OR NOT has_table_privilege('service_role','public.communication_whatsapp_preferences','SELECT') THEN
    RAISE EXCEPTION 'WhatsApp preferences must remain service-role only.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid='public.communication_whatsapp_preference_events'::regclass AND relrowsecurity) THEN
    RAISE EXCEPTION 'WhatsApp preference audit events must have RLS enabled.';
  END IF;
  IF has_table_privilege('anon','public.communication_whatsapp_preference_events','SELECT')
     OR has_table_privilege('authenticated','public.communication_whatsapp_preference_events','SELECT')
     OR has_table_privilege('service_role','public.communication_whatsapp_preference_events','UPDATE')
     OR has_table_privilege('service_role','public.communication_whatsapp_preference_events','DELETE') THEN
    RAISE EXCEPTION 'WhatsApp preference audit events must be private and append-only.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    WHERE c.relname='communication_whatsapp_preference_events'
      AND t.tgname='communication_whatsapp_preference_events_append_only'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'WhatsApp preference audit trigger is missing.';
  END IF;
  IF has_function_privilege('anon','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE')
     OR has_function_privilege('authenticated','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'WhatsApp preference RPC must be service-role only.';
  END IF;
END $$;

SET LOCAL ROLE service_role;
SELECT public.record_communication_whatsapp_support_preference(
  '12345678901','2348012345678','wamid.smoke.stop','opted_out',now()
);
DO $$
DECLARE v_replayed boolean;
BEGIN
  v_replayed := public.record_communication_whatsapp_support_preference(
    '12345678901','2348012345678','wamid.smoke.stop','opted_out',now()
  );
  IF v_replayed THEN RAISE EXCEPTION 'Duplicate WhatsApp preference event was not deduplicated.'; END IF;
END $$;
SELECT public.record_communication_whatsapp_support_preference(
  '12345678901','2348012345678','wamid.smoke.stale','opted_in',now()-interval '1 minute'
);
SELECT public.record_communication_whatsapp_support_preference(
  '12345678901','2348012345678','wamid.smoke.start','opted_in',now()+interval '1 minute'
);
RESET ROLE;

DO $$
BEGIN
  IF (SELECT preference_status FROM public.communication_whatsapp_preferences
      WHERE provider_account_id='12345678901' AND external_contact_id='2348012345678' AND purpose='support') <> 'opted_in' THEN
    RAISE EXCEPTION 'A newer explicit START command must restore the preference; stale events must not override it.';
  END IF;
  IF (SELECT count(*) FROM public.communication_whatsapp_preference_events
      WHERE provider_message_id IN ('wamid.smoke.stop','wamid.smoke.stale','wamid.smoke.start')) <> 3 THEN
    RAISE EXCEPTION 'All distinct customer preference events must be retained in the audit ledger.';
  END IF;
END $$;

ROLLBACK;
