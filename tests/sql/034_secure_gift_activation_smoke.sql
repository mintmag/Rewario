-- Secure paid-gift activation tests.
-- Run after 034_secure_gift_activation_fixture.sql and migration 034.

INSERT INTO public.payment_providers (id, provider_code)
VALUES
    ('10000000-0000-4000-8000-000000000011', 'paystack'),
    ('10000000-0000-4000-8000-000000000012', 'flutterwave');

INSERT INTO auth.users (id)
VALUES
    ('20000000-0000-4000-8000-000000000011'),
    ('20000000-0000-4000-8000-000000000012'),
    ('20000000-0000-4000-8000-000000000013');

INSERT INTO public.payment_transactions (
    id, user_id, provider_id, payment_purpose, related_entity_type,
    related_entity_id, merchant_reference, provider_reference,
    amount_minor, currency_code, currency_exponent, customer_email, status
)
VALUES
(
    '30000000-0000-4000-8000-000000000011',
    '20000000-0000-4000-8000-000000000011',
    '10000000-0000-4000-8000-000000000011',
    'gift_purchase', 'gift', '40000000-0000-4000-8000-000000000011',
    'RWACTIVATEPAYSTACK0001', 'RWACTIVATEPAYSTACK0001',
    5900000, 'NGN', 2, 'sender1@example.com', 'succeeded'
),
(
    '30000000-0000-4000-8000-000000000012',
    '20000000-0000-4000-8000-000000000012',
    '10000000-0000-4000-8000-000000000012',
    'gift_purchase', 'gift', '40000000-0000-4000-8000-000000000012',
    'RWACTIVATEFLUTTERWAVE01', 'RWACTIVATEFLUTTERWAVE01',
    250000, 'NGN', 2, 'sender2@example.com', 'succeeded'
),
(
    '30000000-0000-4000-8000-000000000013',
    '20000000-0000-4000-8000-000000000013',
    '10000000-0000-4000-8000-000000000011',
    'gift_purchase', 'gift', '40000000-0000-4000-8000-000000000013',
    'RWACTIVATEUNPAID00001', 'RWACTIVATEUNPAID00001',
    100000, 'NGN', 2, 'sender3@example.com', 'pending'
);

INSERT INTO public.digital_gifts (
    id, sender_user_id, original_value_minor, remaining_value_minor,
    currency_code, currency_exponent, payment_transaction_id, gift_reference,
    status, reveal_pin_hash, redemption_secret_hash, sender_message
)
VALUES
(
    '40000000-0000-4000-8000-000000000011',
    '20000000-0000-4000-8000-000000000011',
    5900000, 5900000, 'NGN', 2,
    '30000000-0000-4000-8000-000000000011',
    'RWACTIVATEPAYSTACK0001',
    'paid', repeat('1', 64), repeat('2', 64), 'A gift for you.'
),
(
    '40000000-0000-4000-8000-000000000012',
    '20000000-0000-4000-8000-000000000012',
    250000, 250000, 'NGN', 2,
    '30000000-0000-4000-8000-000000000012',
    'RWACTIVATEFLUTTERWAVE01',
    'paid', repeat('3', 64), repeat('4', 64), 'Enjoy your gift.'
),
(
    '40000000-0000-4000-8000-000000000013',
    '20000000-0000-4000-8000-000000000013',
    100000, 0, 'NGN', 2,
    '30000000-0000-4000-8000-000000000013',
    'RWACTIVATEUNPAID00001',
    'paid', repeat('5', 64), repeat('6', 64), 'This gift is not funded.'
);

INSERT INTO public.gift_value_accounts (id, gift_id, currency_code, balance_minor, status)
VALUES
(
    '50000000-0000-4000-8000-000000000011',
    '40000000-0000-4000-8000-000000000011',
    'NGN', 5900000, 'active'
),
(
    '50000000-0000-4000-8000-000000000012',
    '40000000-0000-4000-8000-000000000012',
    'NGN', 250000, 'active'
),
(
    '50000000-0000-4000-8000-000000000013',
    '40000000-0000-4000-8000-000000000013',
    'NGN', 0, 'active'
);

INSERT INTO public.gift_value_ledger_entries (
    account_id, gift_id, amount_minor, entry_type, direction,
    balance_after_minor, idempotency_key
)
VALUES
(
    '50000000-0000-4000-8000-000000000011',
    '40000000-0000-4000-8000-000000000011',
    5900000, 'issuance', 'credit', 5900000,
    'paystack-gift-issuance:30000000-0000-4000-8000-000000000011'
),
(
    '50000000-0000-4000-8000-000000000012',
    '40000000-0000-4000-8000-000000000012',
    250000, 'issuance', 'credit', 250000,
    'flutterwave-gift-issuance:30000000-0000-4000-8000-000000000012'
);

DO $test$
DECLARE
    v_first JSONB;
    v_replay JSONB;
    v_outbox_id UUID;
    v_hash_before TEXT;
BEGIN
    -- Both supported payment providers can activate only their funded gifts.
    v_first := public.activate_paid_gift_with_credentials(
        '40000000-0000-4000-8000-000000000011',
        repeat('a', 64),
        repeat('b', 64),
        pg_catalog.encode(pg_catalog.convert_to('ciphertext-one-with-enough-encrypted-payload-bytes', 'UTF8'), 'base64'),
        repeat('a', 24),
        'v1'
    );

    IF v_first->>'gift_status' <> 'activated'
       OR v_first->>'outbox_status' <> 'pending'
       OR v_first->>'replayed' <> 'false'
    THEN
        RAISE EXCEPTION 'Initial Paystack gift activation result is incorrect: %', v_first;
    END IF;

    v_outbox_id := (v_first->>'outbox_id')::UUID;

    IF (SELECT status FROM public.digital_gifts
        WHERE id = '40000000-0000-4000-8000-000000000011') <> 'activated'
       OR (SELECT activated_at FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000011') IS NULL
       OR (SELECT reveal_pin_hash FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000011') <> repeat('a', 64)
       OR (SELECT redemption_secret_hash FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000011') <> repeat('b', 64)
       OR (SELECT count(*) FROM public.gift_credential_outbox
           WHERE gift_id = '40000000-0000-4000-8000-000000000011') <> 1
       OR (SELECT count(*) FROM public.gift_events
           WHERE gift_id = '40000000-0000-4000-8000-000000000011'
             AND event_type = 'gift_status_changed') <> 1
    THEN
        RAISE EXCEPTION 'Paystack gift activation did not atomically update gift and outbox.';
    END IF;

    -- A replay with different candidate credentials cannot replace issued credentials.
    v_hash_before := (
        SELECT reveal_pin_hash FROM public.digital_gifts
        WHERE id = '40000000-0000-4000-8000-000000000011'
    );

    v_replay := public.activate_paid_gift_with_credentials(
        '40000000-0000-4000-8000-000000000011',
        repeat('c', 64),
        repeat('d', 64),
        pg_catalog.encode(pg_catalog.convert_to('different-ciphertext', 'UTF8'), 'base64'),
        repeat('b', 24),
        'v2'
    );

    IF v_replay->>'replayed' <> 'true'
       OR (v_replay->>'outbox_id')::UUID <> v_outbox_id
       OR (SELECT reveal_pin_hash FROM public.digital_gifts
           WHERE id = '40000000-0000-4000-8000-000000000011') <> v_hash_before
       OR (SELECT payload_nonce FROM public.gift_credential_outbox
           WHERE id = v_outbox_id) <> repeat('a', 24)
    THEN
        RAISE EXCEPTION 'Activation replay replaced an already-issued credential or outbox payload.';
    END IF;

    v_first := public.activate_paid_gift_with_credentials(
        '40000000-0000-4000-8000-000000000012',
        repeat('e', 64),
        repeat('f', 64),
        pg_catalog.encode(pg_catalog.convert_to('ciphertext-two-with-enough-encrypted-payload-bytes', 'UTF8'), 'base64'),
        repeat('c', 24),
        'v1'
    );

    IF v_first->>'gift_status' <> 'activated'
       OR v_first->>'replayed' <> 'false'
    THEN
        RAISE EXCEPTION 'Initial Flutterwave gift activation result is incorrect: %', v_first;
    END IF;

    -- An unfunded or non-successful payment must never activate a gift.
    BEGIN
        PERFORM public.activate_paid_gift_with_credentials(
            '40000000-0000-4000-8000-000000000013',
            repeat('1', 64),
            repeat('2', 64),
            pg_catalog.encode(pg_catalog.convert_to('ciphertext-three-with-enough-encrypted-payload-bytes', 'UTF8'), 'base64'),
            repeat('d', 24),
            'v1'
        );
        RAISE EXCEPTION 'Activation accepted a gift without a successful payment ledger.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Activation accepted a gift without a successful payment ledger.' THEN
                RAISE;
            END IF;
    END;

    -- The encrypted payload is immutable even for service_role.
    BEGIN
        UPDATE public.gift_credential_outbox
        SET payload_ciphertext = pg_catalog.encode(
            pg_catalog.convert_to('tampered-ciphertext', 'UTF8'),
            'base64'
        )
        WHERE id = v_outbox_id;
        RAISE EXCEPTION 'Outbox ciphertext update was unexpectedly allowed.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Outbox ciphertext update was unexpectedly allowed.' THEN
                RAISE;
            END IF;
    END;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Untrusted roles can execute gift activation.';
    END IF;
END;
$test$;

SELECT 'Migration 034 secure paid-gift activation smoke tests passed.' AS result;
