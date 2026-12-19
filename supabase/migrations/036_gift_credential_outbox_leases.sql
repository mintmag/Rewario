-- ============================================================
-- REWARIO
-- STAGE 9.5.34
-- MIGRATION 036 — GIFT CREDENTIAL OUTBOX LEASES AND RETRIES
--
-- Adds concurrency-safe claiming, short worker leases, provider
-- message references and bounded retry/backoff for encrypted
-- gift credential delivery.
-- ============================================================

BEGIN;

ALTER TABLE public.gift_credential_outbox
    ADD COLUMN IF NOT EXISTS claim_token UUID,
    ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS provider_message_id TEXT;

ALTER TABLE public.gift_credential_outbox
    ADD CONSTRAINT gift_credential_outbox_lease_state_valid
    CHECK (
        (status = 'processing' AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR
        (status <> 'processing' AND claim_token IS NULL AND lease_expires_at IS NULL)
    );

ALTER TABLE public.gift_credential_outbox
    ADD CONSTRAINT gift_credential_outbox_provider_message_id_valid
    CHECK (
        provider_message_id IS NULL
        OR char_length(provider_message_id) BETWEEN 1 AND 255
    );

GRANT UPDATE (
    status,
    attempt_count,
    available_at,
    expires_at,
    delivered_at,
    last_error_code,
    updated_at,
    claim_token,
    lease_expires_at,
    provider_message_id
)
ON TABLE public.gift_credential_outbox
TO service_role;

CREATE OR REPLACE FUNCTION private.enforce_gift_credential_outbox_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.id IS DISTINCT FROM OLD.id
           OR NEW.gift_id IS DISTINCT FROM OLD.gift_id
           OR NEW.payload_ciphertext IS DISTINCT FROM OLD.payload_ciphertext
           OR NEW.payload_nonce IS DISTINCT FROM OLD.payload_nonce
           OR NEW.encryption_key_version IS DISTINCT FROM OLD.encryption_key_version
           OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
           OR (
               OLD.provider_message_id IS NOT NULL
               AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id
           )
           OR NEW.created_at IS DISTINCT FROM OLD.created_at
        THEN
            RAISE EXCEPTION 'Gift credential outbox identity and encrypted payload are immutable.';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
            IF OLD.status = 'pending'
               AND NEW.status IN ('processing', 'expired') THEN
                RETURN NEW;
            END IF;

            IF OLD.status = 'processing'
               AND NEW.status IN ('delivered', 'failed', 'pending', 'expired') THEN
                RETURN NEW;
            END IF;

            IF OLD.status = 'failed'
               AND NEW.status IN ('processing', 'pending', 'expired') THEN
                RETURN NEW;
            END IF;

            RAISE EXCEPTION 'Invalid gift credential outbox transition: % -> %.',
                OLD.status, NEW.status;
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_gift_credential_outbox(
    p_limit INTEGER DEFAULT 5
)
RETURNS SETOF public.gift_credential_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 5), 10));
BEGIN
    -- Expire stale pending/failed rows and rows that exhausted their attempts.
    UPDATE public.gift_credential_outbox o
    SET
        status = 'expired',
        claim_token = NULL,
        lease_expires_at = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE (
        o.expires_at <= pg_catalog.clock_timestamp()
        OR (
            o.status IN ('pending', 'failed')
            AND o.attempt_count >= 20
        )
        OR (
            o.status = 'processing'
            AND o.attempt_count >= 20
            AND o.lease_expires_at <= pg_catalog.clock_timestamp()
        )
    );

    RETURN QUERY
    WITH candidates AS (
        SELECT o.id
        FROM public.gift_credential_outbox o
        WHERE (
            (
                o.status IN ('pending', 'failed')
                AND o.available_at <= pg_catalog.clock_timestamp()
            )
            OR
            (
                o.status = 'processing'
                AND o.lease_expires_at <= pg_catalog.clock_timestamp()
            )
        )
          AND o.expires_at > pg_catalog.clock_timestamp()
          AND o.attempt_count < 20
        ORDER BY o.available_at ASC, o.created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT v_limit
    )
    UPDATE public.gift_credential_outbox o
    SET
        status = 'processing',
        attempt_count = o.attempt_count + 1,
        claim_token = gen_random_uuid(),
        lease_expires_at = pg_catalog.clock_timestamp() + INTERVAL '2 minutes',
        last_error_code = NULL,
        updated_at = pg_catalog.clock_timestamp()
    FROM candidates c
    WHERE o.id = c.id
    RETURNING o.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_gift_credential_outbox(
    p_outbox_id UUID,
    p_claim_token UUID,
    p_delivery_status TEXT,
    p_provider_message_id TEXT DEFAULT NULL,
    p_error_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_outbox public.gift_credential_outbox%ROWTYPE;
    v_next_status TEXT;
    v_next_attempt_at TIMESTAMPTZ;
    v_error_code TEXT;
BEGIN
    IF p_outbox_id IS NULL
       OR p_claim_token IS NULL
       OR p_delivery_status IS NULL
       OR p_delivery_status NOT IN ('delivered', 'failed', 'expired')
    THEN
        RAISE EXCEPTION 'Gift credential outbox completion request is invalid.';
    END IF;

    IF p_provider_message_id IS NOT NULL
       AND char_length(p_provider_message_id) NOT BETWEEN 1 AND 255
    THEN
        RAISE EXCEPTION 'Provider message reference is invalid.';
    END IF;

    v_error_code := NULLIF(pg_catalog.upper(pg_catalog.btrim(p_error_code)), '');
    IF v_error_code IS NOT NULL AND v_error_code !~ '^[A-Z0-9_]{1,64}$' THEN
        RAISE EXCEPTION 'Gift credential outbox error code is invalid.';
    END IF;

    SELECT *
    INTO v_outbox
    FROM public.gift_credential_outbox o
    WHERE o.id = p_outbox_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_outbox.status <> 'processing'
       OR v_outbox.claim_token IS DISTINCT FROM p_claim_token
    THEN
        RAISE EXCEPTION 'Gift credential outbox claim is no longer valid.';
    END IF;

    IF p_delivery_status = 'delivered' THEN
        IF p_provider_message_id IS NULL THEN
            RAISE EXCEPTION 'A provider message reference is required for delivered status.';
        END IF;
        v_next_status := 'delivered';
        v_next_attempt_at := v_outbox.available_at;
    ELSIF p_delivery_status = 'expired'
       OR v_outbox.expires_at <= pg_catalog.clock_timestamp()
       OR v_outbox.attempt_count >= 20 THEN
        v_next_status := 'expired';
        v_next_attempt_at := v_outbox.available_at;
    ELSE
        v_next_status := 'failed';
        v_next_attempt_at :=
            pg_catalog.clock_timestamp()
            + pg_catalog.make_interval(
                secs => LEAST(
                    3600,
                    (30 * pg_catalog.power(2, GREATEST(v_outbox.attempt_count - 1, 0)))::INTEGER
                )
            );
    END IF;

    UPDATE public.gift_credential_outbox
    SET
        status = v_next_status,
        available_at = v_next_attempt_at,
        delivered_at = CASE
            WHEN v_next_status = 'delivered' THEN pg_catalog.clock_timestamp()
            ELSE NULL
        END,
        provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
        last_error_code = CASE
            WHEN v_next_status = 'failed' THEN COALESCE(v_error_code, 'PROVIDER_DELIVERY_FAILED')
            WHEN v_next_status = 'expired' THEN COALESCE(v_error_code, 'DELIVERY_EXPIRED')
            ELSE NULL
        END,
        claim_token = NULL,
        lease_expires_at = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_outbox.id;

    RETURN pg_catalog.jsonb_build_object(
        'outbox_id', v_outbox.id,
        'status', v_next_status,
        'attempt_count', v_outbox.attempt_count,
        'provider_message_id', CASE
            WHEN v_next_status = 'delivered' THEN p_provider_message_id
            ELSE NULL
        END,
        'delivered_at', CASE
            WHEN v_next_status = 'delivered' THEN pg_catalog.clock_timestamp()
            ELSE NULL
        END
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_gift_credential_outbox(INTEGER)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.complete_gift_credential_outbox(
    UUID, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_gift_credential_outbox(INTEGER)
TO service_role;

GRANT EXECUTE ON FUNCTION public.complete_gift_credential_outbox(
    UUID, UUID, TEXT, TEXT, TEXT
) TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.claim_gift_credential_outbox(integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.complete_gift_credential_outbox(uuid,uuid,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 036 verification failed: service_role cannot operate the outbox.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.claim_gift_credential_outbox(integer)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.claim_gift_credential_outbox(integer)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.complete_gift_credential_outbox(uuid,uuid,text,text,text)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.complete_gift_credential_outbox(uuid,uuid,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 036 verification failed: untrusted roles can operate the outbox.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.claim_gift_credential_outbox(INTEGER) IS
'Atomically claims pending encrypted gift credential deliveries with SKIP LOCKED, bounded batches and two-minute leases.';

COMMENT ON FUNCTION public.complete_gift_credential_outbox(UUID, UUID, TEXT, TEXT, TEXT) IS
'Completes a claimed encrypted gift credential delivery using its claim token, with bounded exponential retry and no raw credential data.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 036
-- ============================================================
