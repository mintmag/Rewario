-- Migration 029 integration smoke test.
-- Run after 029_atomic_rate_limit_and_idempotency.sql as a privileged role.

SET ROLE service_role;

DO $test$
DECLARE
    v_allowed BOOLEAN;
    v_acquired BOOLEAN;
    v_record JSONB;
    v_token UUID := '3b241101-e2bb-4255-8caf-4136c566a962';
    v_second_token UUID := '4b241101-e2bb-4255-8caf-4136c566a962';
    v_expires BIGINT := (
        extract(epoch FROM (clock_timestamp() + INTERVAL '1 day')) * 1000
    )::BIGINT;
BEGIN
    -- Fixed-window rate limit: two allowed requests, third denied.
    SELECT allowed INTO v_allowed
    FROM public.rewario_consume_rate_limit(
        'sql-smoke:' || repeat('a', 64), 2, 3600
    );
    IF NOT v_allowed THEN
        RAISE EXCEPTION 'First rate-limit request should be allowed.';
    END IF;

    SELECT allowed INTO v_allowed
    FROM public.rewario_consume_rate_limit(
        'sql-smoke:' || repeat('a', 64), 2, 3600
    );
    IF NOT v_allowed THEN
        RAISE EXCEPTION 'Second rate-limit request should be allowed.';
    END IF;

    SELECT allowed INTO v_allowed
    FROM public.rewario_consume_rate_limit(
        'sql-smoke:' || repeat('a', 64), 2, 3600
    );
    IF v_allowed THEN
        RAISE EXCEPTION 'Third rate-limit request should be denied.';
    END IF;

    -- First idempotency claim must be acquired.
    SELECT acquired, record
    INTO v_acquired, v_record
    FROM public.rewario_claim_idempotency(
        repeat('b', 64),
        'sql-smoke',
        'sql-smoke-user',
        repeat('c', 64),
        v_token,
        v_expires,
        300
    );

    IF NOT v_acquired OR v_record->>'status' <> 'processing' THEN
        RAISE EXCEPTION 'Initial idempotency claim was not acquired.';
    END IF;

    -- Only the owner token may complete the operation.
    PERFORM public.rewario_complete_idempotency(
        repeat('b', 64),
        repeat('c', 64),
        v_token,
        200,
        '{"result":"completed"}'::JSONB
    );

    -- Reusing the same key and fingerprint must return a replay,
    -- not grant a second execution claim.
    SELECT acquired, record
    INTO v_acquired, v_record
    FROM public.rewario_claim_idempotency(
        repeat('b', 64),
        'sql-smoke',
        'sql-smoke-user',
        repeat('c', 64),
        v_second_token,
        v_expires,
        300
    );

    IF v_acquired
       OR v_record->>'status' <> 'completed'
       OR v_record->>'responseStatus' <> '200'
       OR v_record->'responseBody'->>'result' <> 'completed' THEN
        RAISE EXCEPTION 'Completed idempotency operation did not replay safely.';
    END IF;
END;
$test$;

RESET ROLE;
