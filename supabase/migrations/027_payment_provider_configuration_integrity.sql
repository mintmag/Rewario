
-- ============================================================
-- REWARIO
-- STAGE 9.9.9
-- MIGRATION 027
-- PAYMENT PROVIDER CONFIGURATION INTEGRITY
-- ============================================================
--
-- Protects payment provider configurations after they have
-- been referenced by payment transactions.
--
-- Also prevents new payment transactions from being routed
-- through disabled or unavailable provider configurations.
--
-- Existing payment records are preserved.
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

    -- --------------------------------------------------------
    -- 1.1 Prevent deletion of referenced configurations.
    -- --------------------------------------------------------

    IF TG_OP = 'DELETE' THEN

        SELECT EXISTS (
            SELECT 1
            FROM public.payment_transactions AS payment
            WHERE payment.provider_config_id = OLD.id
        )
        INTO v_is_referenced;

        IF v_is_referenced THEN

            RAISE EXCEPTION
                'Payment provider configuration cannot be deleted because payment transactions reference it.';

        END IF;

        RETURN OLD;

    END IF;


    -- --------------------------------------------------------
    -- 1.2 Check whether payment history uses this configuration.
    -- --------------------------------------------------------

    SELECT EXISTS (
        SELECT 1
        FROM public.payment_transactions AS payment
        WHERE payment.provider_config_id = OLD.id
    )
    INTO v_is_referenced;


    IF NOT v_is_referenced THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- 1.3 Protect provider identity.
    -- --------------------------------------------------------

    IF NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN

        RAISE EXCEPTION
            'Provider identity cannot be changed after payment transactions have used this configuration.';

    END IF;


    -- --------------------------------------------------------
    -- 1.4 Protect country identity.
    -- --------------------------------------------------------

    IF NEW.country_id IS DISTINCT FROM OLD.country_id THEN

        RAISE EXCEPTION
            'Provider configuration country cannot be changed after payment transactions have used it.';

    END IF;


    -- --------------------------------------------------------
    -- 1.5 Protect currency identity.
    -- --------------------------------------------------------

    IF NEW.currency_code IS DISTINCT FROM OLD.currency_code THEN

        RAISE EXCEPTION
            'Provider configuration currency cannot be changed after payment transactions have used it.';

    END IF;


    -- --------------------------------------------------------
    -- 1.6 Protect payment method identity.
    -- --------------------------------------------------------

    IF NEW.payment_method IS DISTINCT FROM OLD.payment_method THEN

        RAISE EXCEPTION
            'Provider configuration payment method cannot be changed after payment transactions have used it.';

    END IF;


    -- --------------------------------------------------------
    -- 1.7 Protect historical amount limits.
    -- --------------------------------------------------------

    IF NEW.minimum_amount_minor
        IS DISTINCT FROM OLD.minimum_amount_minor
       OR NEW.maximum_amount_minor
        IS DISTINCT FROM OLD.maximum_amount_minor THEN

        RAISE EXCEPTION
            'Provider configuration amount limits cannot be changed after payment transactions have used it. Create a new provider configuration instead.';

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 2. INSTALL PROVIDER CONFIGURATION PROTECTION TRIGGER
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
-- 3. VALIDATE PROVIDER CONFIGURATION ELIGIBILITY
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

    -- No selected configuration means that provider routing
    -- has not yet been assigned.
    IF NEW.provider_config_id IS NULL THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- 3.1 Load the selected configuration.
    -- --------------------------------------------------------

    SELECT *
    INTO v_config
    FROM public.payment_provider_configs AS config
    WHERE config.id = NEW.provider_config_id;


    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Selected payment provider configuration does not exist.';

    END IF;


    -- --------------------------------------------------------
    -- 3.2 Configuration must be enabled.
    -- --------------------------------------------------------

    IF NOT v_config.is_enabled THEN

        RAISE EXCEPTION
            'Selected payment provider configuration is disabled.';

    END IF;


    -- --------------------------------------------------------
    -- 3.3 Configuration must not be in maintenance mode.
    -- --------------------------------------------------------

    IF v_config.maintenance_mode THEN

        RAISE EXCEPTION
            'Selected payment provider configuration is currently in maintenance mode.';

    END IF;


    -- --------------------------------------------------------
    -- 3.4 Load the actual provider.
    -- --------------------------------------------------------

    SELECT *
    INTO v_provider
    FROM public.payment_providers AS provider
    WHERE provider.id = v_config.provider_id;


    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Selected payment provider does not exist.';

    END IF;


    -- --------------------------------------------------------
    -- 3.5 Provider must be active.
    -- --------------------------------------------------------

    IF NOT v_provider.is_active THEN

        RAISE EXCEPTION
            'Selected payment provider is inactive.';

    END IF;


    -- --------------------------------------------------------
    -- 3.6 Provider must not be in maintenance mode.
    -- --------------------------------------------------------

    IF v_provider.maintenance_mode THEN

        RAISE EXCEPTION
            'Selected payment provider is currently in maintenance mode.';

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 4. INSTALL PROVIDER ELIGIBILITY TRIGGER
-- ============================================================

DROP TRIGGER IF EXISTS
payment_provider_config_eligibility
ON public.payment_transactions;


CREATE TRIGGER payment_provider_config_eligibility

BEFORE INSERT OR UPDATE OF provider_config_id
ON public.payment_transactions

FOR EACH ROW

EXECUTE FUNCTION
private.validate_payment_provider_config_eligibility();


-- ============================================================
-- 5. RESTRICT DIRECT EXECUTION OF TRIGGER FUNCTIONS
-- ============================================================

REVOKE ALL ON FUNCTION
private.protect_referenced_payment_provider_config()
FROM PUBLIC, anon, authenticated;


REVOKE ALL ON FUNCTION
private.validate_payment_provider_config_eligibility()
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 6. FINAL STRUCTURAL VERIFICATION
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
            'Migration 027 verification failed: % required triggers are missing.',
            v_missing_triggers;

    END IF;


    RAISE NOTICE
        'REWARIO MIGRATION 027 INSTALLED SUCCESSFULLY.';

    RAISE NOTICE
        'Referenced provider configuration identity is protected.';

    RAISE NOTICE
        'New payment routing checks provider and configuration eligibility.';

END;

$$;


-- ============================================================
-- END OF MIGRATION 027
-- ============================================================

