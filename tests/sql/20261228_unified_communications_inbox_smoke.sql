-- Stage 9.5.263 smoke test: verify communications tables and deny browser access.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.communication_conversations') IS NULL
    OR to_regclass('public.communication_messages') IS NULL
    OR to_regclass('public.communication_provider_events') IS NULL THEN
    RAISE EXCEPTION 'Communications inbox tables are missing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'communication_conversations'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Conversation RLS must be enabled.';
  END IF;
  IF has_table_privilege('authenticated','public.communication_conversations','SELECT')
    OR has_table_privilege('authenticated','public.communication_messages','SELECT')
    OR has_table_privilege('anon','public.communication_provider_events','INSERT') THEN
    RAISE EXCEPTION 'Browser roles must not directly access communication records.';
  END IF;
  IF NOT has_table_privilege('service_role','public.communication_messages','INSERT') THEN
    RAISE EXCEPTION 'Trusted webhook service must be able to record messages.';
  END IF;
END $$;
ROLLBACK;
