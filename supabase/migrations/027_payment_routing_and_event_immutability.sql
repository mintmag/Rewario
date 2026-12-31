
-- ============================================================
-- REWARIO
-- STAGE 9.9.13
-- MIGRATION 027
-- PAYMENT ROUTING AND EVENT IMMUTABILITY REPAIR
--
-- Depends on:
-- 006_transactions_and_payments.sql
-- 026_payment_integrity_controls.sql
--
-- Repairs:
-- 1. Require collection-capable payment providers.
-- 2. Validate routing availability when routing is assigned.
-- 3. Validate provider amount limits only during routing.
-- 4. Do not block existing payments after provider changes.
-- 5. Prevent deletion of payment events.
-- 6. Verify the corrective triggers and functions.
--
-- External provider verification remains the responsibility
-- of trusted payment Edge Functions.
-- ============================================================

BEGIN;


-- ============================================================
-- 1. REPLACE PAYMENT TRANSACTION INTEGRITY FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_transaction_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_currency_exponent SMALLINT;
    v_currency_active BOOLEAN;

    v_config public.payment_provider_configs%ROWTYPE;
    v_provider public.payment_providers%ROWTYPE;

    v_successful_refunds NUMERIC;

    v_routing_changed BOOLEAN := FALSE;

BEGIN

    -- --------------------------------------------------------
    -- 1.1 New payment initial-state validation
    -- --------------------------------------------------------

    IF TG_OP = 'INSERT' THEN

        IF NEW.status <> 'created' THEN
            RAISE EXCEPTION
                'New payments must begin in created status.';
        END IF;

        IF NEW.refunded_amount_minor <> 0 THEN
            RAISE EXCEPTION
                'New payments cannot begin with refunded amounts.';
        END IF;

        IF NEW.paid_at IS NOT NULL THEN
            RAISE EXCEPTION
                'New payments cannot have a paid_at timestamp.';
        END IF;

        v_routing_changed := TRUE;

    END IF;


    -- --------------------------------------------------------
    -- 1.2 Currency registry validation
    -- --------------------------------------------------------

    SELECT
        c.minor_unit_exponent,
        c.is_active
    INTO
        v_currency_exponent,
        v_currency_active
    FROM public.currencies c
    WHERE c.currency_code = NEW.currency_code
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment currency is not registered.';
    END IF;

    IF NEW.currency_exponent
       IS DISTINCT FROM v_currency_exponent THEN

        RAISE EXCEPTION
            'Payment currency exponent does not match currency registry.';

    END IF;


    -- Only new payments require an active currency.
    -- Existing payments must remain processable if a currency
    -- is later disabled for new transactions.

    IF TG_OP = 'INSERT' AND NOT v_currency_active THEN
        RAISE EXCEPTION
            'Inactive currencies cannot be used for new payments.';
    END IF;


    -- --------------------------------------------------------
    -- 1.3 Determine whether provider routing is being assigned
    -- --------------------------------------------------------

    IF TG_OP = 'UPDATE' THEN

        v_routing_changed :=
            NEW.provider_id IS DISTINCT FROM OLD.provider_id
            OR
            NEW.provider_config_id IS DISTINCT FROM OLD.provider_config_id;

    END IF;


    -- --------------------------------------------------------
    -- 1.4 Validate routing only when it is assigned
    -- --------------------------------------------------------

    IF v_routing_changed THEN

        IF TG_OP = 'UPDATE' AND OLD.status <> 'created' THEN
            RAISE EXCEPTION
                'Provider routing can only be assigned while payment is created.';
        END IF;


        -- ----------------------------------------------------
        -- Configuration-based routing
        -- ----------------------------------------------------

        IF NEW.provider_config_id IS NOT NULL THEN

            SELECT *
            INTO v_config
            FROM public.payment_provider_configs pc
            WHERE pc.id = NEW.provider_config_id
            FOR SHARE;

            IF NOT FOUND THEN
                RAISE EXCEPTION
                    'Selected payment provider configuration does not exist.';
            END IF;


            -- Ensure configuration matches the payment.

            IF NEW.provider_id IS DISTINCT FROM v_config.provider_id
               OR NEW.country_id IS DISTINCT FROM v_config.country_id
               OR NEW.currency_code IS DISTINCT FROM v_config.currency_code
               OR NEW.payment_method IS DISTINCT FROM v_config.payment_method THEN

                RAISE EXCEPTION
                    'Payment does not match its selected provider configuration.';

            END IF;


            -- Check configuration availability.

            IF NOT v_config.is_enabled
               OR v_config.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment configuration is disabled or under maintenance.';

            END IF;


            -- Check minimum amount.

            IF NEW.amount_minor < COALESCE(
                v_config.minimum_amount_minor,
                0
            ) THEN

                RAISE EXCEPTION
                    'Payment is below provider minimum amount.';

            END IF;


            -- Check maximum amount.

            IF v_config.maximum_amount_minor IS NOT NULL
               AND NEW.amount_minor > v_config.maximum_amount_minor THEN

                RAISE EXCEPTION
                    'Payment exceeds provider maximum amount.';

            END IF;


            -- ------------------------------------------------
            -- Validate the actual provider
            -- ------------------------------------------------

            SELECT *
            INTO v_provider
            FROM public.payment_providers pp
            WHERE pp.id = v_config.provider_id
            FOR SHARE;

            IF NOT FOUND THEN
                RAISE EXCEPTION
                    'Selected payment provider does not exist.';
            END IF;


            IF NOT v_provider.supports_collections THEN
                RAISE EXCEPTION
                    'Selected provider does not support payment collections.';
            END IF;


            IF NOT v_provider.is_active
               OR v_provider.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment provider is unavailable.';

            END IF;


        -- ----------------------------------------------------
        -- Provider routing without a configuration
        -- ----------------------------------------------------

        ELSIF NEW.provider_id IS NOT NULL THEN

            SELECT *
            INTO v_provider
            FROM public.payment_providers pp
            WHERE pp.id = NEW.provider_id
            FOR SHARE;

            IF NOT FOUND THEN
                RAISE EXCEPTION
                    'Selected payment provider does not exist.';
            END IF;


            IF NOT v_provider.supports_collections THEN
                RAISE EXCEPTION
                    'Selected provider does not support payment collections.';
            END IF;


            IF NOT v_provider.is_active
               OR v_provider.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment provider is unavailable.';

            END IF;

        END IF;

    END IF;


    -- --------------------------------------------------------
    -- 1.5 Immutable payment identity and refund integrity
    -- --------------------------------------------------------

    IF TG_OP = 'UPDATE' THEN

        IF NEW.user_id IS DISTINCT FROM OLD.user_id
           OR NEW.country_id IS DISTINCT FROM OLD.country_id
           OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
           OR NEW.currency_exponent IS DISTINCT FROM OLD.currency_exponent
           OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
           OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
           OR NEW.payment_purpose IS DISTINCT FROM OLD.payment_purpose
           OR NEW.merchant_reference IS DISTINCT FROM OLD.merchant_reference
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR NEW.related_entity_type IS DISTINCT FROM OLD.related_entity_type
           OR NEW.related_entity_id IS DISTINCT FROM OLD.related_entity_id THEN

            RAISE EXCEPTION
                'Original payment identity, amount and currency are immutable.';

        END IF;


        -- An assigned provider cannot be replaced.

        IF OLD.provider_id IS NOT NULL
           AND NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN

            RAISE EXCEPTION
                'Assigned payment provider cannot be changed.';

        END IF;


        IF OLD.provider_config_id IS NOT NULL
           AND NEW.provider_config_id IS DISTINCT FROM OLD.provider_config_id THEN

            RAISE EXCEPTION
                'Assigned provider configuration cannot be changed.';

        END IF;


        -- Provider reference cannot be replaced after assignment.

        IF OLD.provider_reference IS NOT NULL
           AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN

            RAISE EXCEPTION
                'Assigned provider reference cannot be replaced.';

        END IF;


        -- Payment confirmation timestamp is immutable once assigned.

        IF OLD.paid_at IS NOT NULL
           AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN

            RAISE EXCEPTION
                'Payment confirmation timestamp is immutable.';

        END IF;


        -- ----------------------------------------------------
        -- Verify successful refund totals
        -- ----------------------------------------------------

        SELECT COALESCE(SUM(r.amount_minor), 0)
        INTO v_successful_refunds
        FROM public.payment_refunds r
        WHERE r.transaction_id = OLD.id
          AND r.status = 'succeeded';


        IF NEW.refunded_amount_minor
           IS DISTINCT FROM v_successful_refunds THEN

            RAISE EXCEPTION
                'Payment refund total must match successful refund records.';

        END IF;


        IF v_successful_refunds > NEW.amount_minor THEN
            RAISE EXCEPTION
                'Successful refunds cannot exceed original payment amount.';
        END IF;


        -- Refund status must agree with the successful refund total.

        IF v_successful_refunds = 0
           AND NEW.status IN ('partially_refunded', 'refunded') THEN

            RAISE EXCEPTION
                'Payment cannot enter refund status without successful refunds.';

        END IF;


        IF v_successful_refunds > 0
           AND v_successful_refunds < NEW.amount_minor
           AND NEW.status <> 'partially_refunded' THEN

            RAISE EXCEPTION
                'Payment must be partially_refunded while refund total is partial.';

        END IF;


        IF v_successful_refunds = NEW.amount_minor
           AND NEW.status <> 'refunded' THEN

            RAISE EXCEPTION
                'Payment must be refunded when its full amount is refunded.';

        END IF;

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 2. PAYMENT EVENT DELETION PROTECTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.prevent_payment_event_deletion()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    RAISE EXCEPTION
        'Payment event records cannot be deleted. Payment event history is immutable.';

END;

$function$;


-- ============================================================
-- 3. ATTACH PAYMENT EVENT DELETION PROTECTION
-- ============================================================

DROP TRIGGER IF EXISTS payment_event_no_delete
ON public.payment_events;

CREATE TRIGGER payment_event_no_delete
BEFORE DELETE
ON public.payment_events
FOR EACH ROW
EXECUTE FUNCTION private.prevent_payment_event_deletion();


-- ============================================================
-- 4. RESTRICT DIRECT FUNCTION EXECUTION
-- ============================================================

REVOKE ALL ON FUNCTION
    private.enforce_payment_transaction_integrity()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
    private.prevent_payment_event_deletion()
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 5. FINAL VERIFICATION
-- ============================================================

DO $$

DECLARE
    v_trigger_exists BOOLEAN;
    v_function_exists BOOLEAN;

BEGIN

    -- Confirm payment integrity trigger still exists.

    SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger t
        JOIN pg_catalog.pg_class c
          ON c.oid = t.tgrelid
        JOIN pg_catalog.pg_namespace n
          ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'payment_transactions'
          AND t.tgname = 'payment_transaction_integrity'
          AND NOT t.tgisinternal
    )
    INTO v_trigger_exists;

    IF NOT v_trigger_exists THEN
        RAISE EXCEPTION
            'Migration 027 verification failed: payment integrity trigger is missing.';
    END IF;


    -- Confirm event deletion protection trigger exists.

    SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger t
        JOIN pg_catalog.pg_class c
          ON c.oid = t.tgrelid
        JOIN pg_catalog.pg_namespace n
          ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'payment_events'
          AND t.tgname = 'payment_event_no_delete'
          AND NOT t.tgisinternal
    )
    INTO v_trigger_exists;

    IF NOT v_trigger_exists THEN
        RAISE EXCEPTION
            'Migration 027 verification failed: payment event deletion protection is missing.';
    END IF;


    -- Confirm corrective function exists.

    SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n
          ON n.oid = p.pronamespace
        WHERE n.nspname = 'private'
          AND p.proname = 'prevent_payment_event_deletion'
    )
    INTO v_function_exists;

    IF NOT v_function_exists THEN
        RAISE EXCEPTION
            'Migration 027 verification failed: deletion protection function is missing.';
    END IF;


    RAISE NOTICE
        'Migration 027 verification passed. Payment routing and event immutability controls are installed.';

END;

$$;


COMMIT;


-- ============================================================
-- END OF MIGRATION 027
-- ============================================================
