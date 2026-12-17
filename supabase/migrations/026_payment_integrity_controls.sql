
-- ============================================================
-- REWARIO
-- MIGRATION 026
-- PAYMENT INTEGRITY CONTROLS
-- ============================================================
--
-- Purpose:
-- 1. Enforce payment provider configuration consistency.
-- 2. Validate payment currency exponents.
-- 3. Protect payment transaction identity and amounts.
-- 4. Enforce valid payment status transitions.
-- 5. Enforce payment event provider consistency.
-- 6. Enforce controlled payment event processing.
-- 7. Enforce refund provider and currency consistency.
-- 8. Prevent cumulative successful refunds from exceeding
--    the original payment amount.
-- 9. Protect currency exponent definitions.
-- 10. Restrict service_role updates to approved columns.
--
-- Existing payment history is preserved.
--
-- IMPORTANT:
-- This migration does not verify external provider signatures.
-- Supabase Edge Functions must still perform server-to-server
-- verification before recording successful payment outcomes.
--
-- ============================================================


-- ============================================================
-- 1. VALIDATE EXISTING PAYMENT DATA
-- ============================================================

DO $$
DECLARE
    v_count BIGINT;
BEGIN

    -- Currency exponent consistency.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions AS payment
    INNER JOIN public.currencies AS currency
        ON currency.currency_code = payment.currency_code
    WHERE payment.currency_exponent
        IS DISTINCT FROM currency.minor_unit_exponent;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payment transactions have currency exponent mismatches.',
            v_count;
    END IF;


    -- Provider configuration consistency.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions AS payment
    INNER JOIN public.payment_provider_configs AS config
        ON config.id = payment.provider_config_id
    WHERE payment.provider_id
              IS DISTINCT FROM config.provider_id
       OR payment.country_id
              IS DISTINCT FROM config.country_id
       OR payment.currency_code
              IS DISTINCT FROM config.currency_code
       OR payment.payment_method
              IS DISTINCT FROM config.payment_method;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payment transactions have incompatible provider configurations.',
            v_count;
    END IF;


    -- Refund provider consistency.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_refunds AS refund
    INNER JOIN public.payment_transactions AS payment
        ON payment.id = refund.transaction_id
    WHERE refund.provider_id
              IS DISTINCT FROM payment.provider_id
       OR refund.currency_code
              IS DISTINCT FROM payment.currency_code;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % refunds have provider or currency mismatches.',
            v_count;
    END IF;


    -- Existing cumulative refund consistency.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions AS payment
    WHERE payment.refunded_amount_minor
        IS DISTINCT FROM COALESCE(
            (
                SELECT SUM(refund.amount_minor)
                FROM public.payment_refunds AS refund
                WHERE refund.transaction_id = payment.id
                  AND refund.status = 'succeeded'
            ),
            0
        );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payment records have refunded amounts inconsistent with successful refund records. Reconcile them before applying this migration.',
            v_count;
    END IF;


    -- Successful refunds must not exceed original payment.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_transactions AS payment
    WHERE (
        SELECT COALESCE(SUM(refund.amount_minor), 0)
        FROM public.payment_refunds AS refund
        WHERE refund.transaction_id = payment.id
          AND refund.status = 'succeeded'
    ) > payment.amount_minor;

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % payments have successful refunds exceeding their original amount.',
            v_count;
    END IF;


    -- Successful refunds must belong to successful payments.

    SELECT COUNT(*)
    INTO v_count
    FROM public.payment_refunds AS refund
    INNER JOIN public.payment_transactions AS payment
        ON payment.id = refund.transaction_id
    WHERE refund.status = 'succeeded'
      AND payment.status NOT IN (
          'succeeded',
          'partially_refunded',
          'refunded'
      );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 026 stopped: % successful refunds are linked to payments that are not in a successful or refunded state.',
            v_count;
    END IF;


    RAISE NOTICE
        'Migration 026 existing payment data verification passed.';

END;
$$;


-- ============================================================
-- 2. PAYMENT TRANSACTION INTEGRITY FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_transaction_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_currency_exponent SMALLINT;

    v_config public.payment_provider_configs%ROWTYPE;

BEGIN

    -- --------------------------------------------------------
    -- 2.1 Currency exponent verification
    -- --------------------------------------------------------

    SELECT currency.minor_unit_exponent
    INTO v_currency_exponent
    FROM public.currencies AS currency
    WHERE currency.currency_code = NEW.currency_code;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment currency is not registered.';
    END IF;

    IF NEW.currency_exponent
        IS DISTINCT FROM v_currency_exponent THEN

        RAISE EXCEPTION
            'Payment currency exponent does not match the currency registry.';
    END IF;


    -- --------------------------------------------------------
    -- 2.2 Provider configuration consistency
    -- --------------------------------------------------------

    IF NEW.provider_config_id IS NOT NULL THEN

        SELECT *
        INTO v_config
        FROM public.payment_provider_configs AS config
        WHERE config.id = NEW.provider_config_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'Selected payment provider configuration does not exist.';
        END IF;

        IF NEW.provider_id
                IS DISTINCT FROM v_config.provider_id

           OR NEW.country_id
                IS DISTINCT FROM v_config.country_id

           OR NEW.currency_code
                IS DISTINCT FROM v_config.currency_code

           OR NEW.payment_method
                IS DISTINCT FROM v_config.payment_method THEN

            RAISE EXCEPTION
                'Payment transaction does not match its selected provider configuration.';

        END IF;


        IF NEW.amount_minor < COALESCE(
            v_config.minimum_amount_minor,
            0
        ) THEN

            RAISE EXCEPTION
                'Payment amount is below the provider configuration minimum.';

        END IF;


        IF v_config.maximum_amount_minor IS NOT NULL
           AND NEW.amount_minor > v_config.maximum_amount_minor THEN

            RAISE EXCEPTION
                'Payment amount exceeds the provider configuration maximum.';

        END IF;

    END IF;


    -- --------------------------------------------------------
    -- 2.3 Protect original payment identity and amount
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
                'Original payment identity, amount and currency cannot be modified.';

        END IF;


        -- Provider routing may be assigned once if the
        -- transaction was originally created without it.

        IF OLD.provider_id IS NOT NULL
           AND NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN

            RAISE EXCEPTION
                'Payment provider cannot be changed after assignment.';

        END IF;


        IF OLD.provider_config_id IS NOT NULL
           AND NEW.provider_config_id
               IS DISTINCT FROM OLD.provider_config_id THEN

            RAISE EXCEPTION
                'Payment provider configuration cannot be changed after assignment.';

        END IF;


        IF OLD.provider_id IS NULL
           AND NEW.provider_id IS NOT NULL
           AND OLD.status <> 'created' THEN

            RAISE EXCEPTION
                'Provider assignment is only permitted while a payment is in created status.';

        END IF;


        IF OLD.provider_config_id IS NULL
           AND NEW.provider_config_id IS NOT NULL
           AND OLD.status <> 'created' THEN

            RAISE EXCEPTION
                'Provider configuration assignment is only permitted while a payment is in created status.';

        END IF;


        -- A provider reference may be assigned once.
        -- It cannot subsequently be replaced.

        IF OLD.provider_reference IS NOT NULL
           AND NEW.provider_reference
               IS DISTINCT FROM OLD.provider_reference THEN

            RAISE EXCEPTION
                'An assigned provider reference cannot be replaced.';

        END IF;


        -- The successful payment timestamp cannot be
        -- arbitrarily changed after it has been recorded.

        IF OLD.paid_at IS NOT NULL
           AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN

            RAISE EXCEPTION
                'The original payment confirmation timestamp cannot be changed.';

        END IF;

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 3. PAYMENT STATUS TRANSITION FUNCTION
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


    -- Created payment.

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


    -- Pending payment.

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


    -- Processing payment.

    IF OLD.status = 'processing'
       AND NEW.status IN (
           'succeeded',
           'failed',
           'cancelled',
           'expired'
       ) THEN

        RETURN NEW;

    END IF;


    -- Successful payment may enter refund states.

    IF OLD.status = 'succeeded'
       AND NEW.status IN (
           'partially_refunded',
           'refunded'
       ) THEN

        RETURN NEW;

    END IF;


    -- Partial refunds may become fully refunded.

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
-- 4. AUTOMATIC PAYMENT CONFIRMATION TIMESTAMP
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

        NEW.paid_at := COALESCE(
            NEW.paid_at,
            NOW()
        );

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 5. INSTALL PAYMENT TRANSACTION TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS
payment_transaction_integrity
ON public.payment_transactions;

CREATE TRIGGER payment_transaction_integrity
BEFORE INSERT OR UPDATE
ON public.payment_transactions
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_transaction_integrity();


DROP TRIGGER IF EXISTS
payment_status_transition
ON public.payment_transactions;

CREATE TRIGGER payment_status_transition
BEFORE UPDATE OF status
ON public.payment_transactions
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_status_transition();


DROP TRIGGER IF EXISTS
payment_confirmation_timestamp
ON public.payment_transactions;

CREATE TRIGGER payment_confirmation_timestamp
BEFORE UPDATE OF status
ON public.payment_transactions
FOR EACH ROW
WHEN (
    NEW.status = 'succeeded'
)
EXECUTE FUNCTION private.set_payment_confirmation_timestamp();


-- ============================================================
-- 6. PAYMENT EVENT INTEGRITY FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_event_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_payment_provider UUID;

BEGIN

    SELECT payment.provider_id
    INTO v_payment_provider
    FROM public.payment_transactions AS payment
    WHERE payment.id = NEW.transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment event references a nonexistent transaction.';
    END IF;


    IF NEW.provider_id IS NOT NULL
       AND NEW.provider_id
           IS DISTINCT FROM v_payment_provider THEN

        RAISE EXCEPTION
            'Payment event provider does not match the transaction provider.';

    END IF;


    IF NEW.event_source = 'webhook'
       AND (
           NEW.provider_id IS NULL
           OR NEW.provider_event_id IS NULL
       ) THEN

        RAISE EXCEPTION
            'Provider webhook events require a provider and provider event reference.';

    END IF;


    IF TG_OP = 'UPDATE' THEN

        IF NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
           OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
           OR NEW.event_type IS DISTINCT FROM OLD.event_type
           OR NEW.event_source IS DISTINCT FROM OLD.event_source
           OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN

            RAISE EXCEPTION
                'Payment event identity and original receipt information cannot be modified.';

        END IF;

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 7. PAYMENT EVENT STATUS TRANSITION FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_event_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.processing_status
        IS NOT DISTINCT FROM OLD.processing_status THEN

        RETURN NEW;

    END IF;


    IF OLD.processing_status = 'recorded'
       AND NEW.processing_status IN (
           'processing',
           'ignored',
           'failed'
       ) THEN

        RETURN NEW;

    END IF;


    IF OLD.processing_status = 'processing'
       AND NEW.processing_status IN (
           'processed',
           'ignored',
           'failed'
       ) THEN

        RETURN NEW;

    END IF;


    -- A failed event may be retried.

    IF OLD.processing_status = 'failed'
       AND NEW.processing_status = 'processing' THEN

        RETURN NEW;

    END IF;


    RAISE EXCEPTION
        'Invalid payment event processing transition: % -> %.',
        OLD.processing_status,
        NEW.processing_status;

END;

$function$;


-- ============================================================
-- 8. PAYMENT EVENT TIMESTAMP MANAGEMENT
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

        NEW.processed_at := COALESCE(
            NEW.processed_at,
            NOW()
        );

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 9. INSTALL PAYMENT EVENT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS
payment_event_integrity
ON public.payment_events;

CREATE TRIGGER payment_event_integrity
BEFORE INSERT OR UPDATE
ON public.payment_events
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_event_integrity();


DROP TRIGGER IF EXISTS
payment_event_status_transition
ON public.payment_events;

CREATE TRIGGER payment_event_status_transition
BEFORE UPDATE OF processing_status
ON public.payment_events
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_event_status_transition();


DROP TRIGGER IF EXISTS
payment_event_processed_timestamp
ON public.payment_events;

CREATE TRIGGER payment_event_processed_timestamp
BEFORE UPDATE OF processing_status
ON public.payment_events
FOR EACH ROW
WHEN (
    NEW.processing_status = 'processed'
)
EXECUTE FUNCTION private.set_payment_event_processed_timestamp();


-- ============================================================
-- 10. REFUND INTEGRITY FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.enforce_payment_refund_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_payment public.payment_transactions%ROWTYPE;

BEGIN

    IF TG_OP = 'DELETE' THEN

        RAISE EXCEPTION
            'Payment refund records cannot be deleted. Use controlled refund status updates.';

    END IF;


    -- Lock the original payment.
    -- This serialises concurrent refund operations.

    SELECT *
    INTO v_payment
    FROM public.payment_transactions AS payment
    WHERE payment.id = NEW.transaction_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Original payment transaction does not exist.';
    END IF;


    -- Refund must match the original payment.

    IF NEW.provider_id
           IS DISTINCT FROM v_payment.provider_id

       OR NEW.currency_code
           IS DISTINCT FROM v_payment.currency_code THEN

        RAISE EXCEPTION
            'Refund provider and currency must match the original payment.';

    END IF;


    -- Only successful payments may be refunded.

    IF NEW.status IN (
        'pending',
        'succeeded'
    )
    AND v_payment.status NOT IN (
        'succeeded',
        'partially_refunded',
        'refunded'
    ) THEN

        RAISE EXCEPTION
            'Refund processing requires an originally successful payment.';

    END IF;


    IF TG_OP = 'UPDATE' THEN

        IF NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
           OR NEW.provider_id IS DISTINCT FROM OLD.provider_id
           OR NEW.currency_code IS DISTINCT FROM OLD.currency_code
           OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
           OR NEW.refund_reference IS DISTINCT FROM OLD.refund_reference
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN

            RAISE EXCEPTION
                'Original refund identity, amount and currency cannot be modified.';

        END IF;


        IF OLD.status = 'requested'
           AND NEW.status IN (
               'pending',
               'succeeded',
               'failed',
               'cancelled'
           ) THEN

            RETURN NEW;

        END IF;


        IF OLD.status = 'pending'
           AND NEW.status IN (
               'succeeded',
               'failed',
               'cancelled'
           ) THEN

            RETURN NEW;

        END IF;


        IF NEW.status IS DISTINCT FROM OLD.status THEN

            RAISE EXCEPTION
                'Invalid refund status transition: % -> %.',
                OLD.status,
                NEW.status;

        END IF;

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 11. SYNCHRONISE SUCCESSFUL REFUNDS WITH PAYMENT BALANCE
-- ============================================================

CREATE OR REPLACE FUNCTION private.sync_payment_refund_totals()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_transaction_id UUID;
    v_payment public.payment_transactions%ROWTYPE;
    v_total_refunded NUMERIC;

BEGIN

    IF TG_OP = 'DELETE' THEN
        v_transaction_id := OLD.transaction_id;
    ELSE
        v_transaction_id := NEW.transaction_id;
    END IF;


    -- The refund integrity trigger locks this payment
    -- before the refund is inserted or updated.

    SELECT *
    INTO v_payment
    FROM public.payment_transactions AS payment
    WHERE payment.id = v_transaction_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Payment transaction could not be found while synchronising refunds.';
    END IF;


    SELECT COALESCE(
        SUM(refund.amount_minor),
        0
    )
    INTO v_total_refunded
    FROM public.payment_refunds AS refund
    WHERE refund.transaction_id = v_transaction_id
      AND refund.status = 'succeeded';


    IF v_total_refunded > v_payment.amount_minor THEN

        RAISE EXCEPTION
            'Cumulative successful refunds cannot exceed the original payment amount.';

    END IF;


    UPDATE public.payment_transactions
    SET
        refunded_amount_minor = v_total_refunded::BIGINT,

        status = CASE
            WHEN v_total_refunded = 0
                THEN payment_transactions.status

            WHEN v_total_refunded = payment_transactions.amount_minor
                THEN 'refunded'

            ELSE 'partially_refunded'
        END

    WHERE id = v_transaction_id;


    RETURN NULL;

END;

$function$;


-- ============================================================
-- 12. REFUND TIMESTAMP MANAGEMENT
-- ============================================================

CREATE OR REPLACE FUNCTION private.set_payment_refund_processed_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    IF NEW.status IN (
        'succeeded',
        'failed',
        'cancelled'
    )
    AND OLD.status IS DISTINCT FROM NEW.status THEN

        NEW.processed_at := COALESCE(
            NEW.processed_at,
            NOW()
        );

    END IF;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 13. INSTALL REFUND TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS
payment_refund_integrity
ON public.payment_refunds;

CREATE TRIGGER payment_refund_integrity
BEFORE INSERT OR UPDATE OR DELETE
ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.enforce_payment_refund_integrity();


DROP TRIGGER IF EXISTS
payment_refund_processed_timestamp
ON public.payment_refunds;

CREATE TRIGGER payment_refund_processed_timestamp
BEFORE UPDATE OF status
ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.set_payment_refund_processed_timestamp();


DROP TRIGGER IF EXISTS
payment_refund_total_sync
ON public.payment_refunds;

CREATE TRIGGER payment_refund_total_sync
AFTER INSERT OR UPDATE
ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.sync_payment_refund_totals();


-- ============================================================
-- 14. PROTECT CURRENCY EXPONENT DEFINITIONS
-- ============================================================

CREATE OR REPLACE FUNCTION private.protect_currency_exponent()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_table RECORD;
    v_has_records BOOLEAN;

BEGIN

    IF NEW.minor_unit_exponent
        IS NOT DISTINCT FROM OLD.minor_unit_exponent THEN

        RETURN NEW;

    END IF;


    -- Search public tables for records that use this currency.
    -- This covers payment, wallet, gift and other financial
    -- tables that store currency_code.

    FOR v_table IN

        SELECT
            namespace.nspname AS schema_name,
            relation.relname AS table_name

        FROM pg_catalog.pg_class AS relation

        INNER JOIN pg_catalog.pg_namespace AS namespace
            ON namespace.oid = relation.relnamespace

        INNER JOIN pg_catalog.pg_attribute AS attribute
            ON attribute.attrelid = relation.oid

        WHERE namespace.nspname = 'public'
          AND relation.relkind IN ('r', 'p')
          AND attribute.attname = 'currency_code'
          AND attribute.attnum > 0
          AND NOT attribute.attisdropped
          AND relation.oid <> 'public.currencies'::REGCLASS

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
        INTO v_has_records
        USING OLD.currency_code;


        IF v_has_records THEN

            RAISE EXCEPTION
                'Currency exponent cannot be changed because financial records already use currency % in table %.%. Create a controlled currency migration instead.',
                OLD.currency_code,
                v_table.schema_name,
                v_table.table_name;

        END IF;

    END LOOP;


    RETURN NEW;

END;

$function$;


DROP TRIGGER IF EXISTS
currency_exponent_protection
ON public.currencies;

CREATE TRIGGER currency_exponent_protection
BEFORE UPDATE OF minor_unit_exponent
ON public.currencies
FOR EACH ROW
EXECUTE FUNCTION private.protect_currency_exponent();


-- ============================================================
-- 15. RESTRICT PAYMENT TRANSACTION UPDATE PRIVILEGES
-- ============================================================

-- Remove unrestricted table-level UPDATE.

REVOKE UPDATE
ON public.payment_transactions
FROM service_role;


-- Permit only approved backend updates.
-- Original financial identity and amount remain protected.

GRANT UPDATE (
    provider_id,
    provider_config_id,
    status,
    provider_reference,
    failure_code,
    failure_message,
    provider_response_summary,
    paid_at,
    expires_at,
    updated_at
)
ON public.payment_transactions
TO service_role;


-- ============================================================
-- 16. RESTRICT PAYMENT REFUND UPDATE PRIVILEGES
-- ============================================================

REVOKE UPDATE
ON public.payment_refunds
FROM service_role;


GRANT UPDATE (
    status,
    provider_refund_reference,
    reason,
    metadata,
    processed_at,
    updated_at
)
ON public.payment_refunds
TO service_role;


-- ============================================================
-- 17. RESTRICT PAYMENT EVENT UPDATE PRIVILEGES
-- ============================================================

GRANT UPDATE (
    processing_status,
    processed_at,
    payload_summary
)
ON public.payment_events
TO service_role;


-- ============================================================
-- 18. PROTECT CURRENCY EXPONENT COLUMN
-- ============================================================

REVOKE UPDATE
ON public.currencies
FROM service_role;


GRANT UPDATE (
    currency_name,
    currency_symbol,
    is_active,
    updated_at
)
ON public.currencies
TO service_role;


-- ============================================================
-- 19. FUNCTION EXECUTION RESTRICTIONS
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
-- 20. FINAL VERIFICATION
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
                'public.payment_transactions',
                'payment_transaction_integrity'
            ),
            (
                'public.payment_transactions',
                'payment_status_transition'
            ),
            (
                'public.payment_transactions',
                'payment_confirmation_timestamp'
            ),
            (
                'public.payment_events',
                'payment_event_integrity'
            ),
            (
                'public.payment_events',
                'payment_event_status_transition'
            ),
            (
                'public.payment_events',
                'payment_event_processed_timestamp'
            ),
            (
                'public.payment_refunds',
                'payment_refund_integrity'
            ),
            (
                'public.payment_refunds',
                'payment_refund_processed_timestamp'
            ),
            (
                'public.payment_refunds',
                'payment_refund_total_sync'
            ),
            (
                'public.currencies',
                'currency_exponent_protection'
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
          AND relation.relname =
              pg_catalog.split_part(expected.table_name, '.', 2)

          AND trigger_record.tgname = expected.trigger_name
          AND NOT trigger_record.tgisinternal

    );


    IF v_missing_triggers > 0 THEN

        RAISE EXCEPTION
            'Migration 026 verification failed: % expected triggers are missing.',
            v_missing_triggers;

    END IF;


    IF NOT pg_catalog.has_column_privilege(
        'service_role',
        'public.payment_transactions',
        'amount_minor',
        'UPDATE'
    ) = FALSE THEN

        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can still update payment amount.';

    END IF;


    IF NOT pg_catalog.has_column_privilege(
        'service_role',
        'public.currencies',
        'minor_unit_exponent',
        'UPDATE'
    ) = FALSE THEN

        RAISE EXCEPTION
            'Migration 026 verification failed: service_role can still update currency exponent.';

    END IF;


    RAISE NOTICE
        'REWARIO MIGRATION 026 COMPLETED SUCCESSFULLY.';

    RAISE NOTICE
        'Payment provider, currency, status, event and refund integrity controls installed.';

    RAISE NOTICE
        'Cumulative successful refunds are synchronised with original payment records.';

    RAISE NOTICE
        'Restricted financial update privileges verified.';

END;
$$;


-- ============================================================
-- END OF MIGRATION 026
-- ============================================================
