-- ============================================================
-- REWARIO
-- STAGE 9.5.31
-- MIGRATION 032 — NIGERIA FLUTTERWAVE BACKUP PROVIDER SEED
--
-- Adds Flutterwave as a separate, disabled backup collection
-- provider. This migration does not enable automatic failover.
--
-- Existing Paystack payments remain assigned to Paystack.
-- No provider credentials are stored in PostgreSQL.
-- ============================================================

BEGIN;

DO $preflight$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.countries
        WHERE iso2 = 'NG' AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION
            'Migration 032 requires an active Nigeria country record.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.currencies
        WHERE currency_code = 'NGN' AND is_active = TRUE
    ) THEN
        RAISE EXCEPTION
            'Migration 032 requires an active NGN currency record.';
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
    'flutterwave',
    'Flutterwave',
    'Secondary Nigerian payment collection provider for Rewario.',
    TRUE,
    FALSE,
    FALSE,
    TRUE,
    TRUE
)
ON CONFLICT (provider_code) DO NOTHING;

WITH nigeria AS (
    SELECT id
    FROM public.countries
    WHERE iso2 = 'NG'
    LIMIT 1
),
flutterwave AS (
    SELECT id
    FROM public.payment_providers
    WHERE provider_code = 'flutterwave'
    LIMIT 1
),
methods(payment_method) AS (
    VALUES
        ('card'),
        ('bank_transfer'),
        ('ussd')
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
    flutterwave.id,
    'NGN',
    methods.payment_method,
    20,
    FALSE,
    FALSE,
    FALSE,
    '{}'::JSONB,
    'FLUTTERWAVE_SECRET_KEY'
FROM nigeria
CROSS JOIN flutterwave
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
    v_primary_count INTEGER;
BEGIN
    SELECT id INTO v_provider_id
    FROM public.payment_providers
    WHERE provider_code = 'flutterwave';

    IF v_provider_id IS NULL THEN
        RAISE EXCEPTION
            'Migration 032 verification failed: Flutterwave provider is missing.';
    END IF;

    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE is_enabled = TRUE),
        COUNT(*) FILTER (WHERE is_primary = TRUE)
    INTO v_config_count, v_enabled_count, v_primary_count
    FROM public.payment_provider_configs
    WHERE provider_id = v_provider_id
      AND country_id = (
          SELECT id FROM public.countries WHERE iso2 = 'NG'
      )
      AND currency_code = 'NGN'
      AND payment_method IN ('card', 'bank_transfer', 'ussd');

    IF v_config_count <> 3
       OR v_enabled_count <> 0
       OR v_primary_count <> 0 THEN
        RAISE EXCEPTION
            'Migration 032 verification failed: expected three disabled, non-primary Flutterwave routes; found %, enabled %, primary %.',
            v_config_count, v_enabled_count, v_primary_count;
    END IF;
END;
$verification$;

COMMIT;
