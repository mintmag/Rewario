-- ============================================================
-- REWARIO
-- STAGE 9.5.33
-- MIGRATION 035 — NOTIFICATION PROVIDER FOUNDATION SEED
--
-- Registers Termii SMS, Meta WhatsApp Cloud API and Resend email
-- as disabled provider foundations. No credentials are inserted,
-- and no provider is activated or selected as primary.
-- ============================================================

BEGIN;

INSERT INTO public.notification_providers (
    provider_code,
    provider_name,
    provider_type,
    supported_channels,
    website_url,
    is_active,
    is_test_mode,
    priority
)
VALUES
(
    'termii',
    'Termii',
    'sms',
    ARRAY['sms'],
    'https://termii.com',
    FALSE,
    TRUE,
    10
),
(
    'meta_whatsapp',
    'Meta WhatsApp Cloud API',
    'whatsapp',
    ARRAY['whatsapp'],
    'https://developers.facebook.com/docs/whatsapp/cloud-api',
    FALSE,
    TRUE,
    10
),
(
    'resend',
    'Resend',
    'email',
    ARRAY['email'],
    'https://resend.com',
    FALSE,
    TRUE,
    10
)
ON CONFLICT (provider_code) DO NOTHING;

INSERT INTO public.notification_provider_configs (
    provider_id,
    country_code,
    currency_code,
    channel,
    environment,
    secret_reference,
    sender_identifier,
    sender_name,
    configuration,
    is_active,
    is_primary,
    priority
)
SELECT
    p.id,
    'NG',
    'NGN',
    'sms',
    'test',
    'TERMII_API_KEY',
    'TERMII_SENDER_ID',
    'Rewario',
    pg_catalog.jsonb_build_object(
        'api_base_url', 'https://api.ng.termii.com',
        'from_secret_name', 'TERMII_FROM',
        'route', 'generic',
        'endpoint_version', 'connections-v1'
    ),
    FALSE,
    FALSE,
    10
FROM public.notification_providers p
WHERE p.provider_code = 'termii'
  AND NOT EXISTS (
      SELECT 1
      FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id
        AND c.country_code = 'NG'
        AND c.channel = 'sms'
        AND c.environment = 'test'
  );

INSERT INTO public.notification_provider_configs (
    provider_id,
    country_code,
    currency_code,
    channel,
    environment,
    secret_reference,
    sender_identifier,
    sender_name,
    configuration,
    is_active,
    is_primary,
    priority
)
SELECT
    p.id,
    'NG',
    'NGN',
    'whatsapp',
    'test',
    'META_WHATSAPP_ACCESS_TOKEN',
    'META_WHATSAPP_PHONE_NUMBER_ID',
    'Rewario',
    pg_catalog.jsonb_build_object(
        'graph_api_version_secret_name', 'META_GRAPH_API_VERSION',
        'template_messages_only', TRUE,
        'requires_approved_templates', TRUE
    ),
    FALSE,
    FALSE,
    10
FROM public.notification_providers p
WHERE p.provider_code = 'meta_whatsapp'
  AND NOT EXISTS (
      SELECT 1
      FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id
        AND c.country_code = 'NG'
        AND c.channel = 'whatsapp'
        AND c.environment = 'test'
  );

INSERT INTO public.notification_provider_configs (
    provider_id,
    country_code,
    currency_code,
    channel,
    environment,
    secret_reference,
    sender_identifier,
    sender_name,
    configuration,
    is_active,
    is_primary,
    priority
)
SELECT
    p.id,
    'NG',
    'NGN',
    'email',
    'test',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL',
    'Rewario',
    pg_catalog.jsonb_build_object(
        'api_base_url', 'https://api.resend.com',
        'idempotency_supported', TRUE,
        'idempotency_window_hours', 24
    ),
    FALSE,
    FALSE,
    10
FROM public.notification_providers p
WHERE p.provider_code = 'resend'
  AND NOT EXISTS (
      SELECT 1
      FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id
        AND c.country_code = 'NG'
        AND c.channel = 'email'
        AND c.environment = 'test'
  );

INSERT INTO public.notification_provider_configs (
    provider_id, country_code, currency_code, channel, environment,
    secret_reference, sender_identifier, sender_name, configuration,
    is_active, is_primary, priority
)
SELECT
    p.id, 'NG', 'NGN', 'sms', 'production',
    'TERMII_API_KEY', 'TERMII_SENDER_ID', 'Rewario',
    pg_catalog.jsonb_build_object(
        'api_base_url', 'https://api.ng.termii.com',
        'from_secret_name', 'TERMII_FROM',
        'route', 'generic',
        'endpoint_version', 'connections-v1'
    ),
    FALSE, FALSE, 10
FROM public.notification_providers p
WHERE p.provider_code = 'termii'
  AND NOT EXISTS (
      SELECT 1 FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id AND c.country_code = 'NG'
        AND c.channel = 'sms' AND c.environment = 'production'
  );

INSERT INTO public.notification_provider_configs (
    provider_id, country_code, currency_code, channel, environment,
    secret_reference, sender_identifier, sender_name, configuration,
    is_active, is_primary, priority
)
SELECT
    p.id, 'NG', 'NGN', 'whatsapp', 'production',
    'META_WHATSAPP_ACCESS_TOKEN', 'META_WHATSAPP_PHONE_NUMBER_ID', 'Rewario',
    pg_catalog.jsonb_build_object(
        'graph_api_version_secret_name', 'META_GRAPH_API_VERSION',
        'template_messages_only', TRUE,
        'requires_approved_templates', TRUE
    ),
    FALSE, FALSE, 10
FROM public.notification_providers p
WHERE p.provider_code = 'meta_whatsapp'
  AND NOT EXISTS (
      SELECT 1 FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id AND c.country_code = 'NG'
        AND c.channel = 'whatsapp' AND c.environment = 'production'
  );

INSERT INTO public.notification_provider_configs (
    provider_id, country_code, currency_code, channel, environment,
    secret_reference, sender_identifier, sender_name, configuration,
    is_active, is_primary, priority
)
SELECT
    p.id, 'NG', 'NGN', 'email', 'production',
    'RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'Rewario',
    pg_catalog.jsonb_build_object(
        'api_base_url', 'https://api.resend.com',
        'idempotency_supported', TRUE,
        'idempotency_window_hours', 24
    ),
    FALSE, FALSE, 10
FROM public.notification_providers p
WHERE p.provider_code = 'resend'
  AND NOT EXISTS (
      SELECT 1 FROM public.notification_provider_configs c
      WHERE c.provider_id = p.id AND c.country_code = 'NG'
        AND c.channel = 'email' AND c.environment = 'production'
  );

DO $verification$
DECLARE
    v_provider_count INTEGER;
    v_config_count INTEGER;
BEGIN
    SELECT COUNT(DISTINCT provider_code) INTO v_provider_count
    FROM public.notification_providers
    WHERE provider_code IN ('termii', 'meta_whatsapp', 'resend');

    SELECT COUNT(DISTINCT p.provider_code) INTO v_config_count
    FROM public.notification_provider_configs c
    JOIN public.notification_providers p ON p.id = c.provider_id
    WHERE p.provider_code IN ('termii', 'meta_whatsapp', 'resend')
      AND c.country_code = 'NG'
      AND c.environment = 'test';

    IF v_provider_count <> 3 OR v_config_count <> 3 THEN
        RAISE EXCEPTION 'Migration 035 verification failed: disabled notification provider seeds are incomplete.';
    END IF;
END;
$verification$;

COMMENT ON TABLE public.notification_providers IS
'Registered communication providers. Provider credentials remain in Edge Function secrets, not database rows.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 035
-- ============================================================
