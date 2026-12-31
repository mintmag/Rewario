
-- ============================================================
-- REWARIO
-- STAGE 9.9.12
-- MIGRATION 026 — FINAL PAYMENT INTEGRITY CONTROLS
--
-- Complete replacement.
--
-- 1. Existing financial data validation
-- 2. Provider and configuration integrity
-- 3. Active currency enforcement
-- 4. Currency exponent consistency
-- 5. Payment identity and amount protection
-- 6. Payment status transitions
-- 7. Database-controlled payment timestamps
-- 8. Payment event integrity and idempotency
-- 9. Database-controlled event timestamps
-- 10. Refund identity and status protection
-- 11. Atomic refund reservations
-- 12. Successful refund synchronization
-- 13. Database-controlled refund timestamps
-- 14. Currency exponent protection
-- 15. Restricted backend privileges
-- 16. Final structural and privilege verification
--
-- Provider signatures and external payment verification
-- remain responsibilities of trusted Edge Functions.
--
-- ============================================================

BEGIN;


-- ============================================================
-- 1. VERIFY EXISTING PAYMENT AND REFUND DATA
-- ============================================================

DO $$
DECLARE
    v_count BIGINT;
BEGIN

    -- 1.1 Currency exponent consistency.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    JOIN public.currencies c
      ON c.currency_code = p.currency_code
    WHERE p.currency_exponent
          IS DISTINCT FROM c.minor_unit_exponent;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payments have currency exponent mismatches.',
            v_count;
    END IF;


    -- 1.2 Provider configuration consistency.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    JOIN public.payment_provider_configs pc
      ON pc.id = p.provider_config_id
    WHERE p.provider_id IS DISTINCT FROM pc.provider_id
       OR p.country_id IS DISTINCT FROM pc.country_id
       OR p.currency_code IS DISTINCT FROM pc.currency_code
       OR p.payment_method IS DISTINCT FROM pc.payment_method;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payments have incompatible provider configurations.',
            v_count;
    END IF;


    -- 1.3 Refund provider and currency consistency.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_refunds r
    JOIN public.payment_transactions p
      ON p.id = r.transaction_id
    WHERE r.provider_id IS DISTINCT FROM p.provider_id
       OR r.currency_code IS DISTINCT FROM p.currency_code;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % refunds have provider or currency mismatches.',
            v_count;
    END IF;


    -- 1.4 Successful refund totals.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    WHERE p.refunded_amount_minor IS DISTINCT FROM
    COALESCE(
        (
            SELECT SUM(r.amount_minor)
            FROM public.payment_refunds r
            WHERE r.transaction_id = p.id
              AND r.status = 'succeeded'
        ),
        0
    );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payment refund totals require reconciliation.',
            v_count;
    END IF;


    -- 1.5 Successful refunds cannot exceed original payment.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    WHERE COALESCE(
        (
            SELECT SUM(r.amount_minor)
            FROM public.payment_refunds r
            WHERE r.transaction_id = p.id
              AND r.status = 'succeeded'
        ),
        0
    ) > p.amount_minor;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: successful refunds exceed original payment amounts.';
    END IF;


    -- 1.6 Outstanding refund reservations.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    WHERE COALESCE(
        (
            SELECT SUM(r.amount_minor)
            FROM public.payment_refunds r
            WHERE r.transaction_id = p.id
              AND r.status IN (
                  'requested',
                  'pending',
                  'succeeded'
              )
        ),
        0
    ) > p.amount_minor;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: outstanding refund reservations exceed payment amounts.';
    END IF;


    -- 1.7 Payment status must agree with successful refunds.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions p
    WHERE (
        p.refunded_amount_minor = 0
        AND p.status IN ('partially_refunded', 'refunded')
    )
    OR (
        p.refunded_amount_minor > 0
        AND p.refunded_amount_minor < p.amount_minor
        AND p.status <> 'partially_refunded'
    )
    OR (
        p.refunded_amount_minor = p.amount_minor
        AND p.status <> 'refunded'
    );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: payment statuses disagree with refund totals.';
    END IF;


    -- 1.8 Successful refunds require successful parent payments.
    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_refunds r
    JOIN public.payment_transactions p
      ON p.id = r.transaction_id
    WHERE r.status = 'succeeded'
      AND p.status NOT IN (
          'succeeded',
          'partially_refunded',
          'refunded'
      );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: successful refunds belong to unsuccessful payments.';
    END IF;


    RAISE NOTICE
        'Migration 026: existing payment and refund checks passed.';

END;
$$;


-- ============================================================
-- 2. PAYMENT TRANSACTION INTEGRITY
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

BEGIN

    -- New payment records must begin in created status.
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

    END IF;


    -- Lock and validate currency registry record.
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


    -- New payments must use active currencies.
    IF TG_OP = 'INSERT' AND NOT v_currency_active THEN
        RAISE EXCEPTION
            'Inactive currencies cannot be used for new payments.';
    END IF;


    -- Verify selected provider configuration.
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


        IF NEW.provider_id IS DISTINCT FROM v_config.provider_id
           OR NEW.country_id IS DISTINCT FROM v_config.country_id
           OR NEW.currency_code IS DISTINCT FROM v_config.currency_code
           OR NEW.payment_method IS DISTINCT FROM v_config.payment_method THEN

            RAISE EXCEPTION
                'Payment does not match its selected provider configuration.';

        END IF;


        IF NEW.amount_minor < COALESCE(
            v_config.minimum_amount_minor,
            0
        ) THEN

            RAISE EXCEPTION
                'Payment is below provider minimum amount.';

        END IF;


        IF v_config.maximum_amount_minor IS NOT NULL
           AND NEW.amount_minor > v_config.maximum_amount_minor THEN

            RAISE EXCEPTION
                'Payment exceeds provider maximum amount.';

        END IF;


        -- Check availability when initially assigning routing.
        IF TG_OP = 'INSERT'
           OR (
               TG_OP = 'UPDATE'
               AND (
                   NEW.provider_config_id IS DISTINCT FROM OLD.provider_config_id
                   OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
               )
           ) THEN

            IF NOT v_config.is_enabled
               OR v_config.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment configuration is disabled or under maintenance.';

            END IF;


            SELECT *
            INTO v_provider
            FROM public.payment_providers pp
            WHERE pp.id = v_config.provider_id
            FOR SHARE;

            IF NOT FOUND
               OR NOT v_provider.is_active
               OR v_provider.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment provider is unavailable.';

            END IF;

        END IF;

    ELSIF NEW.provider_id IS NOT NULL THEN

        -- Provider without a configuration.
        IF TG_OP = 'INSERT'
           OR (
               TG_OP = 'UPDATE'
               AND NEW.provider_id IS DISTINCT FROM OLD.provider_id
           ) THEN

            SELECT *
            INTO v_provider
            FROM public.payment_providers pp
            WHERE pp.id = NEW.provider_id
            FOR SHARE;

            IF NOT FOUND
               OR NOT v_provider.is_active
               OR v_provider.maintenance_mode THEN

                RAISE EXCEPTION
                    'Selected payment provider is unavailable.';

            END IF;

        END IF;

    END IF;


    IF TG_OP = 'UPDATE' THEN

        -- Original payment identity and amount are immutable.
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


        -- Provider assignment cannot be replaced.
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


        IF OLD.status <> 'created'
           AND (
               NEW.provider_id IS DISTINCT FROM OLD.provider_id
               OR NEW.provider_config_id IS DISTINCT FROM OLD.provider_config_id
           ) THEN

            RAISE EXCEPTION
                'Provider routing can only be assigned while payment is created.';

        END IF;


        -- Provider reference cannot be replaced.
        IF OLD.provider_reference IS NOT NULL
           AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN

            RAISE EXCEPTION
                'Assigned provider reference cannot be replaced.';

        END IF;


        -- Payment confirmation timestamp cannot be changed.
        IF OLD.paid_at IS NOT NULL
           AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN

            RAISE EXCEPTION
                'Payment confirmation timestamp is immutable.';

        END IF;


        -- Successful refund total must match refund records.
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
-- 3. PAYMENT STATUS TRANSITIONS
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
        RETURN NEW;
    END IF;


    IF OLD.status = 'created'
       AND NEW.status IN (
           'pending',
           'processing',
           'failed',
           'cancelled',
           'expired'
       ) THEN
        RETURN NEW;
    END IF;


    IF OLD.status = 'pending'
       AND NEW.status IN (
           'processing',
           'succeeded',
           'failed',
           'cancelled',
           'expired'
       ) THEN
        RETURN NEW;
    END IF;


    IF OLD.status = 'processing'
       AND NEW.status IN (
           'succeeded',
           'failed',
           'cancelled',
           'expired'
       ) THEN
        RETURN NEW;
    END IF;


    IF OLD.status = 'succeeded'
       AND NEW.status IN (
           'partially_refunded',
           'refunded'
       ) THEN
        RETURN NEW;
    END IF;


    IF OLD.status = 'partially_refunded'
       AND NEW.status = 'refunded' THEN
        RETURN NEW;
    END IF;


    RAISE EXCEPTION
        'Invalid payment status transition: % -> %.',
        OLD.status,
        NEW.status;

END;

$function$;


-- ============================================================
-- 4. AUTHORITATIVE PAYMENT TIMESTAMP
-- ============================================================

CREATE OR REPLACE FUNCTION private.set_payment_confirmation_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.status = 'succeeded'
       AND OLD.status IS DISTINCT FROM 'succeeded' THEN

        -- Never accept a caller-supplied timestamp.
        NEW.paid_at := NOW();

    END IF;

    RETURN NEW;

END;

$function$;


-- ============================================================
-- 5. PAYMENT TRANSACTION TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS payment_transaction_integrity
ON public.payment_transactions;

CREATE TRIGGER payment_transaction_integrity
BEFORE INSERT OR UPDATE
ON public.payment_transactions
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_transaction_integrity();


DROP TRIGGER IF EXISTS payment_status_transition
ON public.payment_transactions;

CREATE TRIGGER payment_status_transition
BEFORE UPDATE OF status
ON public.payment_transactions
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_status_transition();


DROP TRIGGER IF EXISTS payment_confirmation_timestamp
ON public.payment_transactions;

CREATE TRIGGER payment_confirmation_timestamp
BEFORE UPDATE OF status
ON public.payment_transactions
FOR EACH ROW
WHEN (NEW.status = 'succeeded')
EXECUTE FUNCTION private.set_payment_confirmation_timestamp();


-- ============================================================
-- 6. PAYMENT EVENT INTEGRITY
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_event_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_provider UUID;

BEGIN

    SELECT p.provider_id
    INTO v_provider
    FROM public.payment_transactions p
    WHERE p.id = NEW.transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment event references a nonexistent payment.';
    END IF;


    IF NEW.provider_id IS NOT NULL
       AND NEW.provider_id IS DISTINCT FROM v_provider THEN

        RAISE EXCEPTION
            'Payment event provider does not match payment provider.';

    END IF;


    IF NEW.event_source = 'webhook'
       AND (
           NEW.provider_id IS NULL
           OR NEW.provider_event_id IS NULL
       ) THEN

        RAISE EXCEPTION
            'Webhook events require provider and provider event reference.';

    END IF;


    IF TG_OP = 'INSERT' THEN

        IF NEW.processing_status <> 'recorded' THEN
            RAISE EXCEPTION
                'New payment events must begin in recorded status.';
        END IF;

        IF NEW.processed_at IS NOT NULL THEN
            RAISE EXCEPTION
                'New payment events cannot have a processed timestamp.';
        END IF;

    END IF;


    IF TG_OP = 'UPDATE' THEN

        IF NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
           OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
           OR NEW.event_type IS DISTINCT FROM OLD.event_type
           OR NEW.event_source IS DISTINCT FROM OLD.event_source
           OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR NEW.received_at IS DISTINCT FROM OLD.received_at
           OR NEW.payload_summary IS DISTINCT FROM OLD.payload_summary THEN

            RAISE EXCEPTION
                'Payment event identity and payload are immutable.';

        END IF;


        IF OLD.processed_at IS NOT NULL
           AND NEW.processed_at IS DISTINCT FROM OLD.processed_at THEN

            RAISE EXCEPTION
                'Payment event processed timestamp is immutable.';

        END IF;

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 7. PAYMENT EVENT STATUS TRANSITIONS
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_event_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.processing_status IS NOT DISTINCT FROM OLD.processing_status THEN
        RETURN NEW;
    END IF;


    IF OLD.processing_status = 'recorded'
       AND NEW.processing_status IN ('processing', 'ignored', 'failed') THEN
        RETURN NEW;
    END IF;


    IF OLD.processing_status = 'processing'
       AND NEW.processing_status IN ('processed', 'ignored', 'failed') THEN
        RETURN NEW;
    END IF;


    IF OLD.processing_status = 'failed'
       AND NEW.processing_status = 'processing' THEN
        RETURN NEW;
    END IF;


    RAISE EXCEPTION
        'Invalid payment event transition: % -> %.',
        OLD.processing_status,
        NEW.processing_status;

END;

$function$;


-- ============================================================
-- 8. AUTHORITATIVE PAYMENT EVENT TIMESTAMP
-- ============================================================

CREATE OR REPLACE FUNCTION private.set_payment_event_processed_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.processing_status = 'processed'
       AND OLD.processing_status IS DISTINCT FROM 'processed' THEN

        NEW.processed_at := NOW();

    END IF;

    RETURN NEW;

END;

$function$;


-- ============================================================
-- 9. PAYMENT EVENT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS payment_event_integrity
ON public.payment_events;

CREATE TRIGGER payment_event_integrity
BEFORE INSERT OR UPDATE
ON public.payment_events
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_event_integrity();


DROP TRIGGER IF EXISTS payment_event_status_transition
ON public.payment_events;

CREATE TRIGGER payment_event_status_transition
BEFORE UPDATE OF processing_status
ON public.payment_events
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_event_status_transition();


DROP TRIGGER IF EXISTS payment_event_processed_timestamp
ON public.payment_events;

CREATE TRIGGER payment_event_processed_timestamp
BEFORE UPDATE OF processing_status
ON public.payment_events
FOR EACH ROW
WHEN (NEW.processing_status = 'processed')
EXECUTE FUNCTION private.set_payment_event_processed_timestamp();


-- ============================================================
-- 10. REFUND INTEGRITY AND RESERVATION CONTROL
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_refund_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_payment public.payment_transactions%ROWTYPE;
    v_reserved NUMERIC;

BEGIN

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            'Refund records cannot be deleted. Use controlled status updates.';
    END IF;


    -- Serialize all refund requests for this payment.
    SELECT *
    INTO v_payment
    FROM public.payment_transactions p
    WHERE p.id = NEW.transaction_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Original payment does not exist.';
    END IF;


    IF NEW.provider_id IS DISTINCT FROM v_payment.provider_id
       OR NEW.currency_code IS DISTINCT FROM v_payment.currency_code THEN

        RAISE EXCEPTION
            'Refund provider and currency must match original payment.';

    END IF;


    IF v_payment.status NOT IN ('succeeded', 'partially_refunded') THEN
        RAISE EXCEPTION
            'Refund requires a successful payment that is not fully refunded.';
    END IF;


    IF TG_OP = 'INSERT' THEN

        IF NEW.status <> 'requested' THEN
            RAISE EXCEPTION
                'New refunds must begin in requested status.';
        END IF;

        IF NEW.processed_at IS NOT NULL THEN
            RAISE EXCEPTION
                'New refunds cannot have a processed timestamp.';
        END IF;

    END IF;


    IF TG_OP = 'UPDATE' THEN

        IF NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
           OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
           OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
           OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
           OR NEW.refund_reference IS DISTINCT FROM OLD.refund_reference
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
           OR NEW.created_by IS DISTINCT FROM OLD.created_by
           OR NEW.reason IS DISTINCT FROM OLD.reason
           OR NEW.metadata IS DISTINCT FROM OLD.metadata THEN

            RAISE EXCEPTION
                'Original refund identity and request information are immutable.';

        END IF;


        IF OLD.provider_refund_reference IS NOT NULL
           AND NEW.provider_refund_reference
               IS DISTINCT FROM OLD.provider_refund_reference THEN

            RAISE EXCEPTION
                'Provider refund reference cannot be replaced.';

        END IF;


        IF OLD.processed_at IS NOT NULL
           AND NEW.processed_at IS DISTINCT FROM OLD.processed_at THEN

            RAISE EXCEPTION
                'Refund processed timestamp is immutable.';

        END IF;


        IF OLD.status = 'requested'
           AND NEW.status IN ('pending', 'failed', 'cancelled') THEN

            NULL;

        ELSIF OLD.status = 'pending'
           AND NEW.status IN ('succeeded', 'failed', 'cancelled') THEN

            NULL;

        ELSIF NEW.status IS DISTINCT FROM OLD.status THEN

            RAISE EXCEPTION
                'Invalid refund transition: % -> %.',
                OLD.status,
                NEW.status;

        END IF;

    END IF;


    -- Include requested, pending and succeeded reservations.
    SELECT COALESCE(SUM(r.amount_minor), 0)
    INTO v_reserved
    FROM public.payment_refunds r
    WHERE r.transaction_id = NEW.transaction_id
      AND r.id IS DISTINCT FROM NEW.id
      AND r.status IN ('requested', 'pending', 'succeeded');


    IF NEW.status IN ('requested', 'pending', 'succeeded') THEN
        v_reserved := v_reserved + NEW.amount_minor;
    END IF;


    IF v_reserved > v_payment.amount_minor THEN
        RAISE EXCEPTION
            'Combined refund reservations exceed original payment amount.';
    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 11. SYNCHRONIZE SUCCESSFUL REFUNDS
-- ============================================================

CREATE OR REPLACE FUNCTION private.sync_payment_refund_totals()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_transaction UUID;
    v_payment public.payment_transactions%ROWTYPE;
    v_total NUMERIC;

BEGIN

    v_transaction := NEW.transaction_id;

    SELECT *
    INTO v_payment
    FROM public.payment_transactions p
    WHERE p.id = v_transaction
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment not found during refund synchronization.';
    END IF;


    SELECT COALESCE(SUM(r.amount_minor), 0)
    INTO v_total
    FROM public.payment_refunds r
    WHERE r.transaction_id = v_transaction
      AND r.status = 'succeeded';


    IF v_total > v_payment.amount_minor THEN
        RAISE EXCEPTION
            'Successful refunds exceed original payment amount.';
    END IF;


    UPDATE public.payment_transactions
    SET
        refunded_amount_minor = v_total::BIGINT,
        status = CASE
            WHEN v_total = 0
                THEN payment_transactions.status
            WHEN v_total = payment_transactions.amount_minor
                THEN 'refunded'
            ELSE 'partially_refunded'
        END
    WHERE id = v_transaction;


    RETURN NULL;

END;

$function$;


-- ============================================================
-- 12. AUTHORITATIVE REFUND TIMESTAMP
-- ============================================================

CREATE OR REPLACE FUNCTION private.set_payment_refund_processed_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.status IN ('succeeded', 'failed', 'cancelled')
       AND OLD.status IS DISTINCT FROM NEW.status THEN

        NEW.processed_at := NOW();

    END IF;

    RETURN NEW;

END;

$function$;


-- ============================================================
-- 13. REFUND TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS payment_refund_integrity
ON public.payment_refunds;

CREATE TRIGGER payment_refund_integrity
BEFORE INSERT OR UPDATE OR DELETE
ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_refund_integrity();


DROP TRIGGER IF EXISTS payment_refund_processed_timestamp
ON public.payment_refunds;

CREATE TRIGGER payment_refund_processed_timestamp
BEFORE UPDATE OF status
ON public.payment_refunds
FOR EACH ROW
WHEN (
    NEW.status IN ('succeeded', 'failed', 'cancelled')
)
EXECUTE FUNCTION private.set_payment_refund_processed_timestamp();


DROP TRIGGER IF EXISTS payment_refund_total_sync
ON public.payment_refunds;

CREATE TRIGGER payment_refund_total_sync
AFTER INSERT OR UPDATE
ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.sync_payment_refund_totals();


-- ============================================================
-- 14. CURRENCY EXPONENT PROTECTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.protect_currency_exponent()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_table RECORD;
    v_exists BOOLEAN;

BEGIN

    IF NEW.minor_unit_exponent
       IS NOT DISTINCT FROM OLD.minor_unit_exponent THEN
        RETURN NEW;
    END IF;


    FOR v_table IN

        SELECT
            n.nspname AS schema_name,
            c.relname AS table_name

        FROM pg_catalog.pg_class c

        JOIN pg_catalog.pg_namespace n
          ON n.oid = c.relnamespace

        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = c.oid

        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND a.attname = 'currency_code'
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND c.oid <> 'public.currencies'::REGCLASS

    LOOP

        EXECUTE pg_catalog.format(
            'SELECT EXISTS (
                SELECT 1
                FROM %I.%I
                WHERE currency_code = $1
                LIMIT 1
            )',
            v_table.schema_name,
            v_table.table_name
        )
        INTO v_exists
        USING OLD.currency_code;


        IF v_exists THEN
            RAISE EXCEPTION
                'Currency exponent cannot change: currency % is already used in %.%.',
                OLD.currency_code,
                v_table.schema_name,
                v_table.table_name;
        END IF;

    END LOOP;


    RETURN NEW;

END;

$function$;


DROP TRIGGER IF EXISTS currency_exponent_protection
ON public.currencies;

CREATE TRIGGER currency_exponent_protection
BEFORE UPDATE OF minor_unit_exponent
ON public.currencies
FOR EACH ROW
EXECUTE FUNCTION private.protect_currency_exponent();


-- ============================================================
-- 15. PAYMENT TRANSACTION UPDATE PRIVILEGES
-- ============================================================

REVOKE UPDATE
ON public.payment_transactions
FROM PUBLIC, anon, authenticated, service_role;

GRANT UPDATE (
    provider_id,
    provider_config_id,
    status,
    provider_reference,
    failure_code,
    failure_message,
    provider_response_summary,
    expires_at,
    updated_at
)
ON public.payment_transactions
TO service_role;


-- ============================================================
-- 16. PAYMENT REFUND UPDATE PRIVILEGES
-- ============================================================

REVOKE UPDATE
ON public.payment_refunds
FROM PUBLIC, anon, authenticated, service_role;

GRANT UPDATE (
    status,
    provider_refund_reference,
    updated_at
)
ON public.payment_refunds
TO service_role;


-- ============================================================
-- 17. PAYMENT EVENT UPDATE PRIVILEGES
-- ============================================================

REVOKE UPDATE
ON public.payment_events
FROM PUBLIC, anon, authenticated, service_role;

GRANT UPDATE (
    processing_status
)
ON public.payment_events
TO service_role;


-- ============================================================
-- 18. CURRENCY UPDATE PRIVILEGES
-- ============================================================

REVOKE UPDATE
ON public.currencies
FROM PUBLIC, anon, authenticated, service_role;

GRANT UPDATE (
    currency_name,
    currency_symbol,
    is_active,
    updated_at
)
ON public.currencies
TO service_role;


-- ============================================================
-- 19. RESTRICT DIRECT TRIGGER FUNCTION EXECUTION
-- ============================================================

REVOKE ALL ON FUNCTION
private.enforce_payment_transaction_integrity()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.enforce_payment_status_transition()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.set_payment_confirmation_timestamp()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.enforce_payment_event_integrity()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.enforce_payment_event_status_transition()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.set_payment_event_processed_timestamp()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.enforce_payment_refund_integrity()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.sync_payment_refund_totals()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.set_payment_refund_processed_timestamp()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
private.protect_currency_exponent()
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 20. FINAL STRUCTURAL AND PRIVILEGE VERIFICATION
-- ============================================================

DO $$
DECLARE
    v_missing INTEGER;
BEGIN

    SELECT COUNT(*)
    INTO v_missing
    FROM (
        VALUES
            ('payment_transactions', 'payment_transaction_integrity'),
            ('payment_transactions', 'payment_status_transition'),
            ('payment_transactions', 'payment_confirmation_timestamp'),
            ('payment_events', 'payment_event_integrity'),
            ('payment_events', 'payment_event_status_transition'),
            ('payment_events', 'payment_event_processed_timestamp'),
            ('payment_refunds', 'payment_refund_integrity'),
            ('payment_refunds', 'payment_refund_processed_timestamp'),
            ('payment_refunds', 'payment_refund_total_sync'),
            ('currencies', 'currency_exponent_protection')
    ) AS expected(table_name, trigger_name)

    WHERE NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger t
        JOIN pg_catalog.pg_class c
          ON c.oid = t.tgrelid
        JOIN pg_catalog.pg_namespace n
          ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = expected.table_name
          AND t.tgname = expected.trigger_name
          AND NOT t.tgisinternal
    );


    IF v_missing > 0 THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: % required triggers are missing.',
            v_missing;
    END IF;


    -- Payment amount must not be directly updateable.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_transactions',
        'amount_minor',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update payment amount.';
    END IF;


    -- Refund total must not be directly updateable.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_transactions',
        'refunded_amount_minor',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update refund totals.';
    END IF;


    -- Payment confirmation timestamp must be trigger-controlled.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_transactions',
        'paid_at',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update paid_at.';
    END IF;


    -- Refund amount must not be directly updateable.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_refunds',
        'amount_minor',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update refund amount.';
    END IF;


    -- Refund timestamp must be trigger-controlled.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_refunds',
        'processed_at',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update refund processed_at.';
    END IF;


    -- Event payload must remain immutable.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_events',
        'payload_summary',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update event payload.';
    END IF;


    -- Event timestamp must be trigger-controlled.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_events',
        'processed_at',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update event processed_at.';
    END IF;


    -- Currency exponent must remain protected.
    IF pg_catalog.has_column_privilege(
        'service_role',
        'public.currencies',
        'minor_unit_exponent',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can update currency exponent.';
    END IF;


    RAISE NOTICE
        'Migration 026 structural and privilege verification passed.';

END;
$$;


COMMIT;


-- ============================================================
-- END OF MIGRATION 026
-- ============================================================

