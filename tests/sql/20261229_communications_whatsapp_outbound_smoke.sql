DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.communication_outbound_whatsapp_replies'::regclass AND relrowsecurity)
  OR has_table_privilege('anon','public.communication_outbound_whatsapp_replies','SELECT')
  OR has_table_privilege('authenticated','public.communication_outbound_whatsapp_replies','SELECT') THEN
  RAISE EXCEPTION 'WhatsApp outbound replies must remain private.';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.communication_outbound_whatsapp_events'::regclass AND relrowsecurity)
  OR has_table_privilege('anon','public.communication_outbound_whatsapp_events','SELECT')
  OR has_table_privilege('authenticated','public.communication_outbound_whatsapp_events','SELECT') THEN
  RAISE EXCEPTION 'WhatsApp outbound events must remain private.';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.communication_outbound_whatsapp_events'::regclass
  AND tgname='communication_outbound_whatsapp_events_append_only' AND NOT tgisinternal) THEN
  RAISE EXCEPTION 'WhatsApp outbound audit events must be append-only.';
 END IF;
END $$;
