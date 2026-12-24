-- Rewario migration 097 smoke test: private, append-only portrait access audit.
DO $$
BEGIN
  IF to_regclass('public.recipient_portrait_access_events') IS NULL THEN
    RAISE EXCEPTION 'Recipient portrait access audit table is missing.';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.recipient_portrait_access_events'::regclass) THEN
    RAISE EXCEPTION 'Recipient portrait access audit table must have RLS enabled.';
  END IF;
  IF has_table_privilege('anon','public.recipient_portrait_access_events','SELECT')
     OR has_table_privilege('authenticated','public.recipient_portrait_access_events','SELECT')
     OR has_table_privilege('anon','public.recipient_portrait_access_events','INSERT')
     OR has_table_privilege('authenticated','public.recipient_portrait_access_events','INSERT')
     OR has_table_privilege('service_role','public.recipient_portrait_access_events','UPDATE')
     OR has_table_privilege('service_role','public.recipient_portrait_access_events','DELETE') THEN
    RAISE EXCEPTION 'Recipient portrait access audit table has unsafe privileges.';
  END IF;
  IF NOT has_table_privilege('service_role','public.recipient_portrait_access_events','INSERT') THEN
    RAISE EXCEPTION 'Service role must be able to append portrait access events.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid='public.recipient_portrait_access_events'::regclass
      AND t.tgname='recipient_portrait_access_events_immutable'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Recipient portrait access audit immutability trigger is missing.';
  END IF;
END $$;
