-- Stage 9.5.272 — channel/purpose preference privacy, audit and ordering smoke.
BEGIN;
DO $$
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_channel_preferences'::regclass)
 OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.communication_channel_preference_events'::regclass) THEN RAISE EXCEPTION 'Preference tables must have RLS enabled.'; END IF;
 IF has_table_privilege('anon','public.communication_channel_preferences','SELECT')
 OR has_table_privilege('authenticated','public.communication_channel_preferences','SELECT')
 OR NOT has_table_privilege('service_role','public.communication_channel_preferences','SELECT')
 OR has_table_privilege('service_role','public.communication_channel_preference_events','UPDATE')
 OR has_table_privilege('service_role','public.communication_channel_preference_events','DELETE') THEN RAISE EXCEPTION 'Preference state must be private and audit events append-only.'; END IF;
 IF has_function_privilege('anon','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Preference recording RPC must be service-role only.'; END IF;
END $$;
SET LOCAL ROLE service_role;
SELECT public.record_communication_channel_preference('email','resend','support@rewario.com','customer@example.com','support','opted_out','provider_webhook','smoke-email-stop-001',now(),'provider-event-001',NULL);
SELECT public.record_communication_channel_preference('email','resend','support@rewario.com','customer@example.com','support','opted_in','provider_webhook','smoke-email-stop-001',now()+interval '1 day','replayed-conflicting-payload',NULL);
SELECT public.record_communication_channel_preference('email','resend','support@rewario.com','customer@example.com','marketing','opted_in','customer_portal','smoke-email-marketing-001',now(),'consent-receipt-001',NULL);
SELECT public.record_communication_channel_preference('whatsapp','meta_whatsapp','12345678901','2348012345678','support','opted_out','customer_message','smoke-wa-stop-001',now(),'wamid.smoke-stop',NULL);
RESET ROLE;
DO $$
BEGIN
 IF (SELECT preference_status FROM public.communication_channel_preferences WHERE channel='email' AND provider_code='resend' AND provider_account_id='support@rewario.com' AND external_contact_id='customer@example.com' AND purpose='support')<>'opted_out' THEN RAISE EXCEPTION 'Email support opt-out not stored.'; END IF;
 IF (SELECT preference_status FROM public.communication_channel_preferences WHERE channel='email' AND provider_code='resend' AND provider_account_id='support@rewario.com' AND external_contact_id='customer@example.com' AND purpose='marketing')<>'opted_in' THEN RAISE EXCEPTION 'Marketing consent must remain independently scoped.'; END IF;
 IF (SELECT count(*) FROM public.communication_channel_preference_events WHERE event_key LIKE 'smoke-%')<>3 THEN RAISE EXCEPTION 'Preference evidence events were not retained.'; END IF;
END $$;
ROLLBACK;
