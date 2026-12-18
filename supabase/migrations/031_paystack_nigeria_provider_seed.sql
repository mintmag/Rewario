-- ============================================================
-- REWARIO
-- STAGE 9.5.31
-- MIGRATION 031 — NIGERIA PAYSTACK PROVIDER REGISTRY SEED
--
-- Adds the Paystack provider registry entry and disabled routing
-- configurations for supported Nigerian collection methods.
--
-- SECURITY:
-- - No API key or webhook secret is stored in PostgreSQL.
-- - Configurations are deliberately disabled until secrets are
--   configured and an administrator explicitly enables routing.
-- - Existing provider/configuration records are not overwritten.
-- ============================================================

BEGIN;

DO $preflight$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.countries
        WHERE iso2 = 'NG' AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION
            'Migration 031 requires an active Nigeria country record.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.currencies
        WHERE currency_code = 'NGN' AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION
            'Migration 031 requires an active NGN currency record.';
    END IF;
END;
$preflight$;

INSERT INTO public.payment_providers (
    provider_code,
    provider_name,
    provider_description,
    supports_collections,
    supports_payouts,
    supports_refunds,
    supports_webhooks,
    supports_payment_verification
)
VALUES (
    'paystack',
    'Paystack',
    'Primary Nigerian payment collection provider for Rewario.',
    TRUE,
    FALSE,
    FALSE,
    TRUE,
    TRUE
)
ON CONFLICT (provider_code) DO NOTHING;

-- Seed supported payment methods as non-enabled routing options.
-- An existing primary provider remains primary; Paystack becomes
-- primary only where no primary route has already been configured.
WITH nigeria AS (
    SELECT id
    FROM public.countries
    WHERE iso2 = 'NG'
    LIMIT 1
),
paystack AS (
    SELECT id
    FROM public.payment_providers
    WHERE provider_code = 'paystack'
    LIMIT 1
),
methods(payment_method, channels) AS (
    VALUES
        ('card', ARRAY['card']::TEXT[]),
        ('bank_transfer', ARRAY['bank_transfer']::TEXT[]),
        ('bank_account', ARRAY['bank']::TEXT[]),
        ('ussd', ARRAY['ussd']::TEXT[])
)
INSERT INTO public.payment_provider_configs (
    country_id,
    provider_id,
    currency_code,
    payment_method,
    priority,
    is_primary,
    is_enabled,
    maintenance_mode,
    public_config,
    credential_secret_name
)
SELECT
    nigeria.id,
    paystack.id,
    'NGN',
    methods.payment_method,
    10,
    NOT EXISTS (
        SELECT 1
        FROM public.payment_provider_configs existing
        WHERE existing.country_id = nigeria.id
          AND existing.currency_code = 'NGN'
          AND existing.payment_method = methods.payment_method
          AND existing.is_primary = TRUE
    ),
    FALSE,
    FALSE,
    pg_catalog.jsonb_build_object(
        'channels',
        to_jsonb(methods.channels)
    ),
    'PAYSTACK_SECRET_KEY'
FROM nigeria
CROSS JOIN paystack
CROSS JOIN methods
ON CONFLICT (
    country_id,
    provider_id,
    currency_code,
    payment_method
) DO NOTHING;

DO $verification$
DECLARE
    v_provider_id UUID;
    v_config_count INTEGER;
    v_enabled_count INTEGER;
BEGIN
    SELECT id INTO v_provider_id
    FROM public.payment_providers
    WHERE provider_code = 'paystack';

    IF v_provider_id IS NULL THEN
        RAISE EXCEPTION
            'Migration 031 verification failed: Paystack provider is missing.';
    END IF;

    SELECT COUNT(*),
           COUNT(*) FILTER (WHERE is_enabled = TRUE)
    INTO v_config_count, v_enabled_count
    FROM public.payment_provider_configs
    WHERE provider_id = v_provider_id
      AND country_id = (
          SELECT id FROM public.countries WHERE iso2 = 'NG'
      )
      AND currency_code = 'NGN'
      AND payment_method IN ('card', 'bank_transfer', 'bank_account', 'ussd');

    IF v_config_count <> 4 THEN
        RAISE EXCEPTION
            'Migration 031 verification failed: expected four Paystack Nigeria routes, found %.',
            v_config_count;
    END IF;

    IF v_enabled_count <> 0 THEN
        RAISE EXCEPTION
            'Migration 031 verification failed: Paystack routes must remain disabled until operator activation.';
    END IF;
END;
$verification$;

COMMIT;
