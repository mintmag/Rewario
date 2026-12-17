
-- ============================================================
-- REWARIO
-- STAGE 9.9.10
-- MIGRATION 027
-- PAYMENT PROVIDER CONFIGURATION INTEGRITY
-- FINAL REPLACEMENT
-- ============================================================
--
-- Protects historical payment provider configurations.
--
-- Enforces consistency between:
--   - Payment provider
--   - Provider configuration
--   - Country
--   - Currency
--   - Payment method
--   - Transaction amount
--
-- Validates:
--   - Configuration enabled status
--   - Configuration maintenance status
--   - Provider active status
--   - Provider maintenance status
--   - Provider collection capability
--
-- Existing payment history is preserved.
--
-- This migration does not execute external payments.
--
-- ============================================================


-- ============================================================
-- 1. PROTECT REFERENCED PROVIDER CONFIGURATIONS
-- ============================================================

CREATE OR REPLACE FUNCTION
private.protect_referenced_payment_provider_config()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_is_referenced BOOLEAN;

BEGIN

    -- Prevent deletion when payment history references
    -- the configuration.

    IF TG_OP = 'DELETE' THEN

        SELECT EXISTS (
            SELECT 1
            FROM public.payment_transactions AS payment
            WHERE payment.provider_config_id = OLD.id
        )
        INTO v_is_referenced;

        IF v_is_referenced THEN

            RAISE EXCEPTION
                'Cannot delete a provider configuration referenced by payment history.';

        END IF;

        RETURN OLD;

    END IF;


    -- Determine whether payment history references
    -- this configuration.

    SELECT EXISTS (
        SELECT 1
        FROM public.payment_transactions AS payment
        WHERE payment.provider_config_id = OLD.id
    )
    INTO v_is_referenced;


    IF NOT v_is_referenced THEN
        RETURN NEW;
    END IF;


    -- Provider identity is historical.

    IF NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN

        RAISE EXCEPTION
            'Provider identity cannot be changed after payment history references this configuration.';

    END IF;


    -- Country identity is historical.

    IF NEW.country_id IS DISTINCT FROM OLD.country_id THEN

        RAISE EXCEPTION
            'Provider configuration country cannot be changed after payment history references it.';

    END IF;


    -- Currency identity is historical.

    IF NEW.currency_code IS DISTINCT FROM OLD.currency_code THEN

        RAISE EXCEPTION
            'Provider configuration currency cannot be changed after payment history references it.';

    END IF;


    -- Payment method identity is historical.

    IF NEW.payment_method IS DISTINCT FROM OLD.payment_method THEN

        RAISE EXCEPTION
            'Provider configuration payment method cannot be changed after payment history references it.';

    END IF;


    -- Historical amount limits must not be rewritten.

    IF NEW.minimum_amount_minor
        IS DISTINCT FROM OLD.minimum_amount_minor

       OR NEW.maximum_amount_minor
        IS DISTINCT FROM OLD.maximum_amount_minor THEN

        RAISE EXCEPTION
            'Historical provider amount limits cannot be changed. Create a new provider configuration instead.';

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 2. INSTALL CONFIGURATION HISTORY PROTECTION
-- ============================================================

DROP TRIGGER IF EXISTS
payment_provider_config_integrity
ON public.payment_provider_configs;


CREATE TRIGGER payment_provider_config_integrity

BEFORE UPDATE OR DELETE
ON public.payment_provider_configs

FOR EACH ROW

EXECUTE FUNCTION
private.protect_referenced_payment_provider_config();


-- ============================================================
-- 3. VALIDATE PAYMENT ROUTING AND PROVIDER ELIGIBILITY
-- ============================================================

CREATE OR REPLACE FUNCTION
private.validate_payment_provider_config_eligibility()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE

    v_config public.payment_provider_configs%ROWTYPE;

    v_provider public.payment_providers%ROWTYPE;

BEGIN

    -- A payment without a selected provider configuration
    -- has not completed provider routing.

    IF NEW.provider_config_id IS NULL THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- 3.1 Lock and retrieve provider configuration.
    --
    -- This prevents a concurrent configuration change from
    -- invalidating the routing check while this transaction
    -- is being processed.
    -- --------------------------------------------------------

    SELECT config.*

    INTO v_config

    FROM public.payment_provider_configs AS config

    WHERE config.id = NEW.provider_config_id

    FOR SHARE;


    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Selected payment provider configuration does not exist.';

    END IF;


    -- --------------------------------------------------------
    -- 3.2 Configuration must be enabled.
    -- --------------------------------------------------------

    IF v_config.is_enabled IS NOT TRUE THEN

        RAISE EXCEPTION
            'Selected payment provider configuration is disabled.';

    END IF;


    -- --------------------------------------------------------
    -- 3.3 Configuration must not be in maintenance mode.
    -- --------------------------------------------------------

    IF v_config.maintenance_mode IS TRUE THEN

        RAISE EXCEPTION
            'Selected payment provider configuration is in maintenance mode.';

    END IF;


    -- --------------------------------------------------------
    -- 3.4 Provider identity must match.
    -- --------------------------------------------------------

    IF NEW.provider_id IS DISTINCT FROM v_config.provider_id THEN

        RAISE EXCEPTION
            'Payment provider ID does not match the selected provider configuration.';

    END IF;


    -- --------------------------------------------------------
    -- 3.5 Country must match.
    -- --------------------------------------------------------

    IF NEW.country_id IS DISTINCT FROM v_config.country_id THEN

        RAISE EXCEPTION
            'Payment country does not match the selected provider configuration.';

    END IF;


    -- --------------------------------------------------------
    -- 3.6 Currency must match.
    -- --------------------------------------------------------

    IF NEW.currency_code IS DISTINCT FROM v_config.currency_code THEN

        RAISE EXCEPTION
            'Payment currency does not match the selected provider configuration.';

    END IF;


    -- --------------------------------------------------------
    -- 3.7 Payment method must match.
    -- --------------------------------------------------------

    IF NEW.payment_method IS DISTINCT FROM v_config.payment_method THEN

        RAISE EXCEPTION
            'Payment method does not match the selected provider configuration.';

    END IF;


    -- --------------------------------------------------------
    -- 3.8 Enforce minimum transaction amount.
    -- --------------------------------------------------------

    IF v_config.minimum_amount_minor IS NOT NULL

       AND NEW.amount_minor < v_config.minimum_amount_minor THEN

        RAISE EXCEPTION
            'Payment amount is below the provider configuration minimum.';

    END IF;


    -- --------------------------------------------------------
    -- 3.9 Enforce maximum transaction amount.
    -- --------------------------------------------------------

    IF v_config.maximum_amount_minor IS NOT NULL

       AND NEW.amount_minor > v_config.maximum_amount_minor THEN

        RAISE EXCEPTION
            'Payment amount exceeds the provider configuration maximum.';

    END IF;


    -- --------------------------------------------------------
    -- 3.10 Lock and retrieve provider.
    -- --------------------------------------------------------

    SELECT provider.*

    INTO v_provider

    FROM public.payment_providers AS provider

    WHERE provider.id = v_config.provider_id

    FOR SHARE;


    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Selected payment provider does not exist.';

    END IF;


    -- --------------------------------------------------------
    -- 3.11 Provider must be active.
    -- --------------------------------------------------------

    IF v_provider.is_active IS NOT TRUE THEN

        RAISE EXCEPTION
            'Selected payment provider is inactive.';

    END IF;


    -- --------------------------------------------------------
    -- 3.12 Provider must not be in maintenance mode.
    -- --------------------------------------------------------

    IF v_provider.maintenance_mode IS TRUE THEN

        RAISE EXCEPTION
            'Selected payment provider is in maintenance mode.';

    END IF;


    -- --------------------------------------------------------
    -- 3.13 Provider must support collections.
    --
    -- payment_transactions represents incoming payments.
    -- A payout-only provider cannot be used for collections.
    -- --------------------------------------------------------

    IF v_provider.supports_collections IS NOT TRUE THEN

        RAISE EXCEPTION
            'Selected payment provider does not support payment collections.';

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 4. INSTALL COMPLETE PAYMENT ROUTING VALIDATION
-- ============================================================

DROP TRIGGER IF EXISTS
payment_provider_config_eligibility
ON public.payment_transactions;


CREATE TRIGGER payment_provider_config_eligibility

BEFORE INSERT

OR UPDATE OF
    provider_config_id,
    provider_id,
    country_id,
    currency_code,
    payment_method,
    amount_minor

ON public.payment_transactions

FOR EACH ROW

EXECUTE FUNCTION
private.validate_payment_provider_config_eligibility();


-- ============================================================
-- 5. RESTRICT DIRECT FUNCTION EXECUTION
-- ============================================================

REVOKE ALL ON FUNCTION
private.protect_referenced_payment_provider_config()
FROM PUBLIC, anon, authenticated;


REVOKE ALL ON FUNCTION
private.validate_payment_provider_config_eligibility()
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 6. STRUCTURAL VERIFICATION
-- ============================================================

DO $$

DECLARE

    v_missing_triggers INTEGER;

BEGIN

    SELECT COUNT(*)

    INTO v_missing_triggers

    FROM (

        VALUES

            (
                'payment_provider_configs',
                'payment_provider_config_integrity'
            ),

            (
                'payment_transactions',
                'payment_provider_config_eligibility'
            )

    ) AS expected(table_name, trigger_name)

    WHERE NOT EXISTS (

        SELECT 1

        FROM pg_catalog.pg_trigger AS trigger_record

        INNER JOIN pg_catalog.pg_class AS relation

            ON relation.oid = trigger_record.tgrelid

        INNER JOIN pg_catalog.pg_namespace AS namespace

            ON namespace.oid = relation.relnamespace

        WHERE namespace.nspname = 'public'

          AND relation.relname = expected.table_name

          AND trigger_record.tgname = expected.trigger_name

          AND NOT trigger_record.tgisinternal

    );


    IF v_missing_triggers > 0 THEN

        RAISE EXCEPTION
            'Migration 027 verification failed. Missing required triggers: %.',
            v_missing_triggers;

    END IF;


    RAISE NOTICE
        'REWARIO MIGRATION 027 STRUCTURAL VERIFICATION PASSED.';

    RAISE NOTICE
        'Referenced provider configuration identity is protected.';

    RAISE NOTICE
        'Payment provider and configuration consistency is enforced.';

    RAISE NOTICE
        'Country, currency and payment method consistency is enforced.';

    RAISE NOTICE
        'Provider amount limits are enforced.';

    RAISE NOTICE
        'Provider collection eligibility is enforced.';

END;

$$;


-- ============================================================
-- END OF REWARIO MIGRATION 027
-- ============================================================
