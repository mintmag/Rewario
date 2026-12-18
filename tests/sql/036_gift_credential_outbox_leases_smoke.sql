-- Leased secure gift credential outbox tests.
-- Run after fixture 034, migration 034 and migration 036.

INSERT INTO auth.users (id)
VALUES
    ('20000000-0000-4000-8000-000000000021'),
    ('20000000-0000-4000-8000-000000000022'),
    ('20000000-0000-4000-8000-000000000023'),
    ('20000000-0000-4000-8000-000000000024'),
    ('20000000-0000-4000-8000-000000000025');

INSERT INTO public.digital_gifts (
    id, sender_user_id, original_value_minor, remaining_value_minor,
    currency_code, currency_exponent, gift_reference,
    reveal_pin_hash, redemption_secret_hash, sender_message, status
)
VALUES
(
    '40000000-0000-4000-8000-000000000021',
    '20000000-0000-4000-8000-000000000021',
    10000, 10000, 'NGN', 2, 'RWOUTBOXTEST0000000000000001',
    repeat('1', 64), repeat('2', 64), 'Outbox test one.', 'activated'
),
(
    '40000000-0000-4000-8000-000000000022',
    '20000000-0000-4000-8000-000000000022',
    10000, 10000, 'NGN', 2, 'RWOUTBOXTEST0000000000000002',
    repeat('3', 64), repeat('4', 64), 'Outbox test two.', 'activated'
),
(
    '40000000-0000-4000-8000-000000000023',
    '20000000-0000-4000-8000-000000000023',
    10000, 10000, 'NGN', 2, 'RWOUTBOXTEST0000000000000003',
    repeat('5', 64), repeat('6', 64), 'Outbox test three.', 'activated'
),
(
    '40000000-0000-4000-8000-000000000024',
    '20000000-0000-4000-8000-000000000024',
    10000, 10000, 'NGN', 2, 'RWOUTBOXTEST0000000000000004',
    repeat('7', 64), repeat('8', 64), 'Outbox test four.', 'activated'
),
(
    '40000000-0000-4000-8000-000000000025',
    '20000000-0000-4000-8000-000000000025',
    10000, 10000, 'NGN', 2, 'RWOUTBOXTEST0000000000000005',
    repeat('9', 64), repeat('a', 64), 'Outbox test five.', 'activated'
);

INSERT INTO public.gift_credential_outbox (
    gift_id, payload_ciphertext, payload_nonce, encryption_key_version,
    status, attempt_count, available_at, expires_at, created_at, idempotency_key,
    claim_token, lease_expires_at
)
VALUES
(
    '40000000-0000-4000-8000-000000000021',
    pg_catalog.encode(pg_catalog.convert_to('encrypted-outbox-payload-one-long-enough', 'UTF8'), 'base64'),
    repeat('a', 24), 'v1', 'pending', 0, NOW() - INTERVAL '5 minutes',
    NOW() + INTERVAL '1 day', NOW() - INTERVAL '4 minutes',
    'gift-credentials:40000000-0000-4000-8000-000000000021',
    NULL, NULL
),
(
    '40000000-0000-4000-8000-000000000022',
    pg_catalog.encode(pg_catalog.convert_to('encrypted-outbox-payload-two-long-enough', 'UTF8'), 'base64'),
    repeat('b', 24), 'v1', 'pending', 0, NOW() - INTERVAL '4 minutes',
    NOW() + INTERVAL '1 day', NOW() - INTERVAL '3 minutes',
    'gift-credentials:40000000-0000-4000-8000-000000000022',
    NULL, NULL
),
(
    '40000000-0000-4000-8000-000000000023',
    pg_catalog.encode(pg_catalog.convert_to('encrypted-outbox-payload-three-long-enough', 'UTF8'), 'base64'),
    repeat('c', 24), 'v1', 'pending', 0, NOW() - INTERVAL '5 minutes',
    NOW() - INTERVAL '1 hour', NOW() - INTERVAL '2 hours',
    'gift-credentials:40000000-0000-4000-8000-000000000023',
    NULL, NULL
),
(
    '40000000-0000-4000-8000-000000000024',
    pg_catalog.encode(pg_catalog.convert_to('encrypted-outbox-payload-four-long-enough', 'UTF8'), 'base64'),
    repeat('d', 24), 'v1', 'pending', 20, NOW() - INTERVAL '5 minutes',
    NOW() + INTERVAL '1 day', NOW() - INTERVAL '1 minute',
    'gift-credentials:40000000-0000-4000-8000-000000000024',
    NULL, NULL
),
(
    '40000000-0000-4000-8000-000000000025',
    pg_catalog.encode(pg_catalog.convert_to('encrypted-outbox-payload-five-long-enough', 'UTF8'), 'base64'),
    repeat('e', 24), 'v1', 'processing', 20, NOW() - INTERVAL '1 minute',
    NOW() + INTERVAL '1 day', NOW() - INTERVAL '1 minute',
    'gift-credentials:40000000-0000-4000-8000-000000000025',
    '90000000-0000-4000-8000-000000000025', NOW() + INTERVAL '1 minute'
);

DO $test$
DECLARE
    v_claim_one public.gift_credential_outbox%ROWTYPE;
    v_claim_two public.gift_credential_outbox%ROWTYPE;
    v_claim_reclaimed public.gift_credential_outbox%ROWTYPE;
    v_claim_retry public.gift_credential_outbox%ROWTYPE;
    v_live_lease_token UUID := '90000000-0000-4000-8000-000000000025';
    v_completion JSONB;
BEGIN
    -- First claim is exclusive and establishes a short lease.
    SELECT * INTO v_claim_one
    FROM public.claim_gift_credential_outbox(1);

    IF v_claim_one.id IS NULL
       OR v_claim_one.gift_id <> '40000000-0000-4000-8000-000000000021'
       OR v_claim_one.status <> 'processing'
       OR v_claim_one.attempt_count <> 1
       OR v_claim_one.claim_token IS NULL
       OR v_claim_one.lease_expires_at <= NOW()
    THEN
        RAISE EXCEPTION 'First outbox claim did not establish an exclusive lease.';
    END IF;

    -- A second worker cannot claim a row whose lease is still valid.
    SELECT * INTO v_claim_two
    FROM public.claim_gift_credential_outbox(1);

    IF v_claim_two.id IS NULL
       OR v_claim_two.gift_id <> '40000000-0000-4000-8000-000000000022'
       OR v_claim_two.id = v_claim_one.id
    THEN
        RAISE EXCEPTION 'Outbox claim did not skip an actively leased row.';
    END IF;

    -- An expired lease can be reclaimed; the new worker receives a new token.
    UPDATE public.gift_credential_outbox
    SET lease_expires_at = NOW() - INTERVAL '1 second'
    WHERE id = v_claim_one.id;

    SELECT * INTO v_claim_reclaimed
    FROM public.claim_gift_credential_outbox(1);

    IF v_claim_reclaimed.id <> v_claim_one.id
       OR v_claim_reclaimed.status <> 'processing'
       OR v_claim_reclaimed.attempt_count <> 2
       OR v_claim_reclaimed.claim_token = v_claim_one.claim_token
    THEN
        RAISE EXCEPTION 'Expired outbox lease was not safely reclaimed.';
    END IF;

    -- The previous worker's token is now stale and cannot complete the row.
    BEGIN
        PERFORM public.complete_gift_credential_outbox(
            v_claim_one.id,
            v_claim_one.claim_token,
            'delivered',
            'resend-message-stale',
            NULL
        );
        RAISE EXCEPTION 'Expired lease token was accepted after reclaim.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Expired lease token was accepted after reclaim.' THEN
                RAISE;
            END IF;
    END;

    v_completion := public.complete_gift_credential_outbox(
        v_claim_reclaimed.id,
        v_claim_reclaimed.claim_token,
        'delivered',
        'resend-message-123',
        NULL
    );

    IF v_completion->>'status' <> 'delivered'
       OR (SELECT status FROM public.gift_credential_outbox WHERE id = v_claim_one.id) <> 'delivered'
       OR (SELECT delivered_at FROM public.gift_credential_outbox WHERE id = v_claim_one.id) IS NULL
       OR (SELECT claim_token FROM public.gift_credential_outbox WHERE id = v_claim_one.id) IS NOT NULL
       OR (SELECT provider_message_id FROM public.gift_credential_outbox WHERE id = v_claim_one.id) <> 'resend-message-123'
    THEN
        RAISE EXCEPTION 'Successful outbox completion was not persisted.';
    END IF;

    -- A stale claim token cannot complete an already completed item.
    BEGIN
        PERFORM public.complete_gift_credential_outbox(
            v_claim_one.id,
            v_claim_one.claim_token,
            'delivered',
            'resend-message-duplicate',
            NULL
        );
        RAISE EXCEPTION 'Stale outbox claim token was accepted.';
    EXCEPTION
        WHEN OTHERS THEN
            IF SQLERRM = 'Stale outbox claim token was accepted.' THEN
                RAISE;
            END IF;
    END;

    -- Failed delivery is delayed with backoff and can later be reclaimed.
    PERFORM public.complete_gift_credential_outbox(
        v_claim_two.id,
        v_claim_two.claim_token,
        'failed',
        NULL,
        'PROVIDER_TEMPORARY_FAILURE'
    );

    IF (SELECT status FROM public.gift_credential_outbox WHERE id = v_claim_two.id) <> 'failed'
       OR (SELECT available_at FROM public.gift_credential_outbox WHERE id = v_claim_two.id) <= NOW()
    THEN
        RAISE EXCEPTION 'Failed outbox delivery was not delayed for retry.';
    END IF;

    UPDATE public.gift_credential_outbox
    SET available_at = NOW() - INTERVAL '1 second'
    WHERE id = v_claim_two.id;

    SELECT * INTO v_claim_retry
    FROM public.claim_gift_credential_outbox(1);

    IF v_claim_retry.id <> v_claim_two.id
       OR v_claim_retry.status <> 'processing'
       OR v_claim_retry.attempt_count <> 2
       OR v_claim_retry.claim_token = v_claim_two.claim_token
    THEN
        RAISE EXCEPTION 'Failed outbox delivery was not safely reclaimed.';
    END IF;

    -- A live 20th attempt must retain its lease until the worker finishes or the lease expires.
    IF (SELECT status FROM public.gift_credential_outbox
        WHERE gift_id = '40000000-0000-4000-8000-000000000025') <> 'processing'
       OR (SELECT claim_token FROM public.gift_credential_outbox
           WHERE gift_id = '40000000-0000-4000-8000-000000000025') <> v_live_lease_token
    THEN
        RAISE EXCEPTION 'An active final-attempt lease was expired prematurely.';
    END IF;

    -- Expired and exhausted rows are marked expired, never claimed.
    PERFORM public.claim_gift_credential_outbox(10);

    IF (SELECT status FROM public.gift_credential_outbox
        WHERE gift_id = '40000000-0000-4000-8000-000000000023') <> 'expired'
       OR (SELECT status FROM public.gift_credential_outbox
           WHERE gift_id = '40000000-0000-4000-8000-000000000024') <> 'expired'
    THEN
        RAISE EXCEPTION 'Expired or exhausted outbox items were not closed.';
    END IF;

    UPDATE public.gift_credential_outbox
    SET lease_expires_at = NOW() - INTERVAL '1 second'
    WHERE gift_id = '40000000-0000-4000-8000-000000000025';

    PERFORM public.claim_gift_credential_outbox(10);

    IF (SELECT status FROM public.gift_credential_outbox
        WHERE gift_id = '40000000-0000-4000-8000-000000000025') <> 'expired'
    THEN
        RAISE EXCEPTION 'Exhausted final-attempt row was not expired after its lease ended.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.claim_gift_credential_outbox(integer)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.claim_gift_credential_outbox(integer)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Untrusted roles can claim encrypted gift credentials.';
    END IF;
END;
$test$;

SELECT 'Migration 036 gift credential outbox lease smoke tests passed.' AS result;
