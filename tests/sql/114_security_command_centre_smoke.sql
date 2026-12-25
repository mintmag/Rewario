-- Rewario migration 114 smoke checks.
DO $$
BEGIN
  IF to_regclass('public.security_event_reviews') IS NULL THEN
    RAISE EXCEPTION 'security_event_reviews table is missing';
  END IF;
  IF to_regclass('public.security_alert_outbox') IS NULL THEN
    RAISE EXCEPTION 'security_alert_outbox table is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.security_event_reviews'::regclass) THEN
    RAISE EXCEPTION 'security_event_reviews must have RLS enabled';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.security_alert_outbox'::regclass) THEN
    RAISE EXCEPTION 'security_alert_outbox must have RLS enabled';
  END IF;
  IF has_table_privilege('anon','public.security_event_reviews','SELECT')
     OR has_table_privilege('authenticated','public.security_event_reviews','SELECT')
     OR has_table_privilege('anon','public.security_alert_outbox','SELECT')
     OR has_table_privilege('authenticated','public.security_alert_outbox','SELECT') THEN
    RAISE EXCEPTION 'Ordinary application roles must not read security reviews or alert outbox';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.security_events'::regclass
      AND tgname='security_event_queue_super_admin_alerts'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Super Admin alert trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.security_event_reviews'::regclass
      AND tgname='security_event_reviews_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Security review immutability trigger is missing';
  END IF;
END;
$$;
