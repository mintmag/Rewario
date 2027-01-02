DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_messages' AND column_name='email_authentication_status') THEN
    RAISE EXCEPTION 'Email sender authentication status is missing.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.communication_message_attachments'::regclass AND relrowsecurity)
    OR has_table_privilege('anon','public.communication_message_attachments','SELECT')
    OR has_table_privilege('authenticated','public.communication_message_attachments','SELECT') THEN
    RAISE EXCEPTION 'Communication attachments must remain private.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='communication_outbound_replies' AND column_name='email_message_id') THEN
    RAISE EXCEPTION 'Outbound email Message-ID threading metadata is missing.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.communication_outbound_replies'::regclass AND relrowsecurity)
    OR has_table_privilege('anon','public.communication_outbound_replies','SELECT')
    OR has_table_privilege('authenticated','public.communication_outbound_replies','SELECT') THEN
    RAISE EXCEPTION 'Outbound reply records must remain private.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.communication_outbound_reply_events'::regclass AND relrowsecurity)
    OR has_table_privilege('anon','public.communication_outbound_reply_events','SELECT')
    OR has_table_privilege('authenticated','public.communication_outbound_reply_events','SELECT') THEN
    RAISE EXCEPTION 'Outbound reply audit events must remain private.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid='public.communication_outbound_reply_events'::regclass
      AND tgname='communication_outbound_reply_events_append_only' AND NOT tgisinternal
  ) THEN RAISE EXCEPTION 'Outbound reply audit must be append-only.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='communication-quarantine' AND public=false AND file_size_limit=8388608) THEN
    RAISE EXCEPTION 'Private communications quarantine bucket is missing.';
  END IF;
END $$;
