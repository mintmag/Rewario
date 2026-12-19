-- Runtime smoke tests for public.confirm_flutterwave_gift_payment().
-- Run after 033_atomic_flutterwave_gift_funding_fixture.sql and migration 033.

INSERT INTO public.payment_providers (id, provider_code)
VALUES ('10000000-0000-4000-8000-000000000001', 'flutterwave');

INSERT INTO auth.users (id)
VALUES
    ('20000000-0000-4000-8000-000000000001'),
    ('20000000-0000-4000-8000-000000000002');

INSERT INTO public.payment_transactions (
    id, user_id, provider_id, payment_purpose, related_entity_type,
    related_entity_id, merchant_reference, provider_reference,
    amount_minor, currency_code, currency_exponent, customer_email, status
)
VALUES
(
    '30000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000001',
    'gift_purchase', 'gift', '40000000-0000-4000-8000-000000000001',
    'RWTESTPAYMENT000001', 'RWTESTPAYMENT000001',
    125050, 'NGN', 2, 'sender@example.com', 'pending'
),
(
    '30000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000001',
    'gift_purchase', 'gift', '40000000-0000-4000-8000-000000000002',
    'RWTESTPAYMENT000002', 'RWTESTPAYMENT000002',
    50000, 'NGN', 2, 'second@example.com', 'pending'
);

INSERT INTO public.digital_gifts (
    id, sender_user_id, original_value_minor, remaining_value_minor,
    currency_code, currency_exponent, payment_transaction_id, status
)
VALUES
(
    '40000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001',
    125050, 0, 'NGN', 2, NULL, 'draft'
),
(
    '40000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002',
    50000, 0, 'NGN', 2, NULL, 'draft'
);

INSERT INTO public.gift_value_accounts (id, gift_id, currency_code, balance_minor, status)
VALUES
(
    '50000000-0000-4000-8000-000000000001',
    '40000000-0000-4000-8000-000000000001',
    'NGN', 0, 'active'
),
(
    '50000000-0000-4000-8000-000000000002',
    '40000000-0000-4000-8000-000000000002',
    'NGN', 0, 'locked'
);

DO $test$
DECLARE
    v_result JSONB;
    v_count INTEGER;
BEGIN
    -- First successful confirmation funds the gift and succeeds the payment.
    v_result := public.confirm_flutterwave_gift_payment(
        '30000000-0000-4000-8000-000000000001',
        'RWTESTPAYMENT000001',
        125050,
        'NGN',
        'sender@example.com',
        '987654321'
    );

    IF v_result->>'funded' <> 'true'
       OR v_result->>'replayed' <> 'false'
       OR v_result->>'payment_status' <> 'succeeded'
       OR v_result->>'gift_status' <> 'paid'
       OR v_result->>'balance_minor' <> '125050'
    THEN
        RAISE EXCEPTION 'Initial Flutterwave funding result was incorrect: %', v_result;
    END IF;

    IF (SELECT status FROM public.payment_transactions
        WHERE id = '30000000-0000-4000-8000-000000000001') <> 'succeeded'
       OR (SELECT status FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000001') <> 'paid'
       OR (SELECT payment_transaction_id FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000001')
            <> '30000000-0000-4000-8000-000000000001'
       OR (SELECT balance_minor FROM public.gift_value_accounts
           WHERE gift_id = '40000000-0000-4000-8000-000000000001') <> 125050
       OR (SELECT count(*) FROM public.gift_value_ledger_entries
           WHERE gift_id = '40000000-0000-4000-8000-000000000001') <> 1
       OR (SELECT count(*) FROM public.gift_events
           WHERE gift_id = '40000000-0000-4000-8000-000000000001'
             AND event_type = 'gift_status_changed') <> 2
    THEN
        RAISE EXCEPTION 'Atomic funding did not update all financial records and lifecycle events.';
    END IF;

    -- A retry returns a read-only replay; it cannot issue a second credit/event.
    v_result := public.confirm_flutterwave_gift_payment(
        '30000000-0000-4000-8000-000000000001',
        'RWTESTPAYMENT000001',
        125050,
        'NGN',
        'sender@example.com',
        '987654321'
    );

    IF v_result->>'replayed' <> 'true' THEN
        RAISE EXCEPTION 'Repeated funding did not return a replay result.';
    END IF;

    SELECT count(*) INTO v_count
    FROM public.gift_value_ledger_entries
    WHERE gift_id = '40000000-0000-4000-8000-000000000001';

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'Repeated funding created duplicate ledger entries.';
    END IF;

    SELECT count(*) INTO v_count
    FROM public.payment_events
    WHERE transaction_id = '30000000-0000-4000-8000-000000000001'
      AND processing_status = 'processed';

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'Verification event was not recorded exactly once.';
    END IF;

    -- A provider response with a mismatched amount must be rejected.
    BEGIN
        PERFORM public.confirm_flutterwave_gift_payment(
            '30000000-0000-4000-8000-000000000001',
            'RWTESTPAYMENT000001',
            125051,
            'NGN',
            'sender@example.com',
            '987654321'
        );
        RAISE EXCEPTION 'Mismatched amount was unexpectedly accepted.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Mismatched amount was unexpectedly accepted.' THEN
                RAISE;
            END IF;
    END;

    -- A Flutterwave funding RPC must refuse a payment assigned to Paystack.
    INSERT INTO public.payment_providers (id, provider_code)
    VALUES ('10000000-0000-4000-8000-000000000002', 'paystack');

    UPDATE public.payment_transactions
    SET provider_id = '10000000-0000-4000-8000-000000000002'
    WHERE id = '30000000-0000-4000-8000-000000000002';

    BEGIN
        PERFORM public.confirm_flutterwave_gift_payment(
            '30000000-0000-4000-8000-000000000002',
            'RWTESTPAYMENT000002',
            50000,
            'NGN',
            'second@example.com',
            '987654322'
        );
        RAISE EXCEPTION 'Flutterwave RPC accepted a Paystack payment.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Flutterwave RPC accepted a Paystack payment.' THEN
                RAISE;
            END IF;
    END;

    UPDATE public.payment_transactions
    SET provider_id = '10000000-0000-4000-8000-000000000001'
    WHERE id = '30000000-0000-4000-8000-000000000002';

    -- An injected ledger insert failure must roll back prior gift/payment mutations.
    BEGIN
        PERFORM public.confirm_flutterwave_gift_payment(
            '30000000-0000-4000-8000-000000000002',
            'RWTESTPAYMENT000002',
            50000,
            'NGN',
            'second@example.com',
            '987654322'
        );
        RAISE EXCEPTION 'Injected ledger failure was unexpectedly ignored.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Injected ledger failure was unexpectedly ignored.' THEN
                RAISE;
            END IF;
    END;

    IF (SELECT status FROM public.payment_transactions
        WHERE id = '30000000-0000-4000-8000-000000000002') <> 'pending'
       OR (SELECT status FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000002') <> 'draft'
       OR (SELECT payment_transaction_id FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000002') IS NOT NULL
       OR (SELECT remaining_value_minor FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000002') <> 0
       OR (SELECT balance_minor FROM public.gift_value_accounts
           WHERE gift_id = '40000000-0000-4000-8000-000000000002') <> 0
       OR (SELECT count(*) FROM public.gift_value_ledger_entries
           WHERE gift_id = '40000000-0000-4000-8000-000000000002') <> 0
       OR (SELECT count(*) FROM public.gift_events
           WHERE gift_id = '40000000-0000-4000-8000-000000000002') <> 0
    THEN
        RAISE EXCEPTION 'Failed funding attempt left partial financial changes.';
    END IF;
END;
$test$;

SELECT 'Migration 033 atomic Flutterwave gift funding smoke tests passed.' AS result;
