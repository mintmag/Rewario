-- ============================================================
-- REWARIO
-- STAGE 9.5.31
-- MIGRATION 033
-- ATOMIC FLUTTERWAVE GIFT PAYMENT CONFIRMATION AND VALUE ISSUANCE
--
-- Depends on:
-- 006_transactions_and_payments.sql
-- 007_digital_gifts.sql
-- 026_payment_integrity_controls.sql
-- 027_payment_routing_and_event_immutability.sql
--
-- This migration is intentionally repository-only until separately
-- reviewed and explicitly approved for application.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.confirm_flutterwave_gift_payment(
    p_payment_transaction_id UUID,
    p_verified_reference TEXT,
    p_verified_amount_minor BIGINT,
    p_verified_currency TEXT,
    p_verified_customer_email TEXT,
    p_provider_transaction_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_payment public.payment_transactions%ROWTYPE;
    v_gift public.digital_gifts%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_ledger public.gift_value_ledger_entries%ROWTYPE;
    v_provider_code TEXT;
    v_ledger_key TEXT;
    v_event_key TEXT;
BEGIN
    -- Validate the trusted verification result before touching records.
    IF p_payment_transaction_id IS NULL
       OR p_verified_reference IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) < 8
       OR pg_catalog.length(p_verified_reference) > 100
       OR p_verified_amount_minor IS NULL
       OR p_verified_amount_minor <= 0
       OR p_verified_currency IS NULL
       OR pg_catalog.upper(pg_catalog.btrim(p_verified_currency)) <> 'NGN'
       OR p_verified_customer_email IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_verified_customer_email)) > 254
       OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
       OR p_provider_transaction_id IS NULL
       OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
    THEN
        RAISE EXCEPTION 'Verified Flutterwave payment data is invalid.';
    END IF;

    v_ledger_key := 'flutterwave-gift-issuance:' || p_payment_transaction_id::TEXT;
    v_event_key := 'flutterwave-payment-verified:' || p_payment_transaction_id::TEXT;

    -- Serialize all confirmation attempts for this payment.
    SELECT *
    INTO v_payment
    FROM public.payment_transactions p
    WHERE p.id = p_payment_transaction_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment transaction was not found.';
    END IF;

    SELECT pp.provider_code
    INTO v_provider_code
    FROM public.payment_providers pp
    WHERE pp.id = v_payment.provider_id;

    IF v_provider_code IS DISTINCT FROM 'flutterwave' THEN
        RAISE EXCEPTION 'Payment transaction is not routed to Flutterwave.';
    END IF;

    -- Match the provider's verified response to the immutable local payment.
    IF v_payment.payment_purpose <> 'gift_purchase'
       OR v_payment.related_entity_type <> 'gift'
       OR v_payment.related_entity_id IS NULL
       OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
       OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
       OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
       OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code))
            IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(p_verified_currency))
       OR v_payment.customer_email IS NULL
       OR pg_catalog.lower(pg_catalog.btrim(v_payment.customer_email))
            IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
    THEN
        RAISE EXCEPTION 'Verified Flutterwave payment does not match the original transaction.';
    END IF;

    -- A retry after a committed funding operation must be a read-only replay.
    IF v_payment.status = 'succeeded' THEN
        SELECT *
        INTO v_gift
        FROM public.digital_gifts g
        WHERE g.id = v_payment.related_entity_id
        FOR UPDATE;

        IF NOT FOUND
           OR v_gift.payment_transaction_id IS DISTINCT FROM v_payment.id
           OR v_gift.sender_user_id IS DISTINCT FROM v_payment.user_id
        THEN
            RAISE EXCEPTION 'Successful payment has an inconsistent gift association.';
        END IF;

        SELECT *
        INTO v_ledger
        FROM public.gift_value_ledger_entries e
        WHERE e.idempotency_key = v_ledger_key;

        IF NOT FOUND
           OR v_ledger.gift_id IS DISTINCT FROM v_gift.id
           OR v_ledger.amount_minor IS DISTINCT FROM v_payment.amount_minor
           OR v_ledger.entry_type <> 'issuance'
           OR v_ledger.direction <> 'credit'
        THEN
            RAISE EXCEPTION 'Successful payment is missing its matching gift-value issuance.';
        END IF;

        SELECT *
        INTO v_account
        FROM public.gift_value_accounts a
        WHERE a.gift_id = v_gift.id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Gift value account is missing.';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'payment_transaction_id', v_payment.id,
            'gift_id', v_gift.id,
            'payment_status', v_payment.status,
            'gift_status', v_gift.status,
            'balance_minor', v_account.balance_minor,
            'funded', TRUE,
            'replayed', TRUE
        );
    END IF;

    IF v_payment.status NOT IN ('pending', 'processing') THEN
        RAISE EXCEPTION 'Payment is not in a confirmable state.';
    END IF;

    -- Lock and validate the associated gift before posting any value.
    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_payment.related_entity_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Payment gift was not found.';
    END IF;

    IF v_gift.sender_user_id IS DISTINCT FROM v_payment.user_id
       OR v_gift.original_value_minor IS DISTINCT FROM v_payment.amount_minor
       OR pg_catalog.btrim(v_gift.currency_code)
            IS DISTINCT FROM pg_catalog.btrim(v_payment.currency_code)
       OR v_gift.currency_exponent IS DISTINCT FROM v_payment.currency_exponent
       OR v_gift.payment_transaction_id IS NOT NULL
          AND v_gift.payment_transaction_id IS DISTINCT FROM v_payment.id
       OR v_gift.status NOT IN ('draft', 'payment_pending')
    THEN
        RAISE EXCEPTION 'Gift does not match the payment or is not awaiting payment.';
    END IF;

    SELECT *
    INTO v_account
    FROM public.gift_value_accounts a
    WHERE a.gift_id = v_gift.id
    FOR UPDATE;

    IF NOT FOUND
       OR v_account.status <> 'active'
       OR v_account.currency_code IS DISTINCT FROM v_gift.currency_code
       OR v_account.balance_minor <> 0
    THEN
        RAISE EXCEPTION 'Gift value account is not in its expected unfunded state.';
    END IF;

    -- Link the paid transaction and mark the gift paid. The credential
    -- placeholders remain unissued: a later secure activation workflow
    -- must replace them before the gift can be revealed or redeemed.
    UPDATE public.digital_gifts
    SET payment_transaction_id = v_payment.id,
        status = CASE
            WHEN status = 'draft' THEN 'payment_pending'
            ELSE status
        END,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id;

    -- This existing ledger function updates the account, cached gift balance
    -- and append-only ledger row in the same database transaction.
    SELECT *
    INTO v_ledger
    FROM public.post_gift_value_ledger_entry(
        v_account.id,
        v_gift.id,
        'issuance',
        'credit',
        v_payment.amount_minor,
        v_ledger_key,
        'payment_transaction',
        v_payment.id,
        'Gift value issued after verified Flutterwave payment.',
        pg_catalog.jsonb_build_object(
            'provider', 'flutterwave',
            'provider_transaction_id', p_provider_transaction_id,
            'provider_reference', p_verified_reference,
            'payment_transaction_id', v_payment.id,
            'verification', 'server_to_server'
        ),
        v_payment.user_id
    );

    -- Follow the existing gift lifecycle state machine: draft ->
    -- payment_pending -> paid. Both transitions are part of this transaction.
    UPDATE public.digital_gifts
    SET status = 'paid',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id
      AND status = 'payment_pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift could not transition from payment_pending to paid.';
    END IF;

    -- The existing database trigger supplies the authoritative paid_at value.
    UPDATE public.payment_transactions
    SET status = 'succeeded'
    WHERE id = v_payment.id;

    -- Preserve an immutable, sanitized verification event.
    INSERT INTO public.payment_events (
        transaction_id,
        provider_id,
        event_type,
        event_source,
        idempotency_key,
        processing_status,
        payload_summary
    )
    VALUES (
        v_payment.id,
        v_payment.provider_id,
        'payment.verified.success',
        'verification',
        v_event_key,
        'recorded',
        pg_catalog.jsonb_build_object(
            'provider', 'flutterwave',
            'provider_transaction_id', p_provider_transaction_id,
            'reference', p_verified_reference,
            'amount_minor', v_payment.amount_minor,
            'currency', pg_catalog.btrim(v_payment.currency_code),
            'gift_id', v_gift.id
        )
    );

    UPDATE public.payment_events
    SET processing_status = 'processing'
    WHERE idempotency_key = v_event_key;

    UPDATE public.payment_events
    SET processing_status = 'processed'
    WHERE idempotency_key = v_event_key;

    RETURN pg_catalog.jsonb_build_object(
        'payment_transaction_id', v_payment.id,
        'gift_id', v_gift.id,
        'payment_status', 'succeeded',
        'gift_status', 'paid',
        'balance_minor', v_ledger.balance_after_minor,
        'ledger_entry_id', v_ledger.id,
        'funded', TRUE,
        'replayed', FALSE
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_flutterwave_gift_payment(
    UUID, TEXT, BIGINT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_flutterwave_gift_payment(
    UUID, TEXT, BIGINT, TEXT, TEXT, TEXT
) TO service_role;

COMMENT ON FUNCTION public.confirm_flutterwave_gift_payment(
    UUID, TEXT, BIGINT, TEXT, TEXT, TEXT
) IS
'Atomically confirms a server-verified Flutterwave gift payment, links the gift, issues its monetary value through the append-only gift ledger, and records an immutable verification event. Repeated confirmations are read-only replays. Does not activate or deliver unissued gift credentials.';

DO $verification$
BEGIN
    IF pg_catalog.to_regprocedure(
        'public.confirm_flutterwave_gift_payment(uuid,text,bigint,text,text,text)'
    ) IS NULL THEN
        RAISE EXCEPTION 'Migration 033 verification failed: payment funding RPC is missing.';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.confirm_flutterwave_gift_payment(uuid,text,bigint,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 033 verification failed: service_role cannot execute the funding RPC.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.confirm_flutterwave_gift_payment(uuid,text,bigint,text,text,text)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.confirm_flutterwave_gift_payment(uuid,text,bigint,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 033 verification failed: an untrusted role can execute the funding RPC.';
    END IF;
END;
$verification$;

COMMIT;

-- ============================================================
-- END OF MIGRATION 033
-- ============================================================
