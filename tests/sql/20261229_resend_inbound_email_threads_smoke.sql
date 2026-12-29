DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='communication_conversations' AND column_name='email_thread_key'
  ) THEN RAISE EXCEPTION 'Email thread key is missing.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='communication_conversations_provider_thread_unique'
  ) THEN RAISE EXCEPTION 'Provider conversation thread uniqueness is missing.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='communication_messages' AND column_name='email_message_id'
  ) THEN RAISE EXCEPTION 'RFC Message-ID metadata is missing.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='communication_messages' AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Communications message RLS must remain enabled.'; END IF;
  IF has_table_privilege('anon','public.communication_messages','SELECT')
    OR has_table_privilege('authenticated','public.communication_messages','SELECT') THEN
    RAISE EXCEPTION 'Browser roles must not read communications message content.';
  END IF;
END $$;
