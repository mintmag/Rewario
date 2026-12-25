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
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.user_roles'::regclass
      AND tgname='security_audit_user_roles'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'User role change security trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.role_permissions'::regclass
      AND tgname='security_audit_role_permissions'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Role permission change security trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.user_permissions'::regclass
      AND tgname='security_audit_user_permissions'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'User permission change security trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.regional_admin_assignments'::regclass
      AND tgname='security_audit_regional_admin_assignments'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Regional admin assignment security trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.payment_provider_configs'::regclass
      AND tgname='security_audit_payment_provider_configs'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Payment provider configuration security trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.payment_provider_routing_audit'::regclass
      AND tgname='security_audit_payment_provider_routing'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Payment routing audit security trigger is missing';
  END IF;
  IF NOT has_function_privilege('service_role','public.is_payment_checkout_initialized(uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Service role must be able to verify platform checkout initialization';
  END IF;
  IF has_function_privilege('anon','public.is_payment_checkout_initialized(uuid,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.is_payment_checkout_initialized(uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Only service role may verify internal payment checkout initialization';
  END IF;
  IF NOT private.audit_payload_is_safe(jsonb_build_object(
    'attempted_identifier_fingerprint','fingerprint',
    'attempted_super_admin_login',true,
    'attempted_super_admin_reset_request',true,
    'provider_transaction_id','provider-tx',
    'reference_fingerprint','fingerprint',
    'provider_reference_configured',true,
    'actor_user_reference','user-id',
    'admin_network_country_changed',false
  )) THEN
    RAISE EXCEPTION 'Security telemetry metadata must pass the audit-safe payload validator';
  END IF;
  IF has_column_privilege('authenticated','public.corporate_gifting_campaigns','campaign_settings','SELECT') THEN
    RAISE EXCEPTION 'Corporate members must not directly read private campaign branding snapshots';
  END IF;
  IF NOT has_column_privilege('authenticated','public.corporate_gifting_campaigns','campaign_name','SELECT')
     OR NOT has_table_privilege('service_role','public.corporate_gifting_campaigns','SELECT') THEN
    RAISE EXCEPTION 'Safe corporate campaign read access must remain available';
  END IF;
END;
$$;
