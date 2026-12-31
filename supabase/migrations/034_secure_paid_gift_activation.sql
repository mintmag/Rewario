-- ============================================================
-- REWARIO
-- STAGE 9.5.32
-- MIGRATION 034 — SECURE PAID GIFT ACTIVATION
--
-- Activates only a payment-funded gift after independent provider
-- verification has already been committed by migration 030 or 033.
-- Raw reveal PINs and redemption secrets are never stored here.
-- Only keyed credential hashes and an encrypted delivery outbox
-- payload are persisted.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.gift_credential_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL UNIQUE
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    payload_ciphertext TEXT NOT NULL,
    payload_nonce TEXT NOT NULL,
    encryption_key_version TEXT NOT NULL,

    status TEXT NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
    delivered_at TIMESTAMPTZ,
    last_error_code TEXT,

    idempotency_key TEXT NOT NULL UNIQUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT gift_credential_outbox_ciphertext_valid
        CHECK (
            char_length(payload_ciphertext) >= 24
            AND payload_ciphertext ~ '^[A-Za-z0-9+/]+={0,2}$'
        ),

    CONSTRAINT gift_credential_outbox_nonce_valid
        CHECK (payload_nonce ~ '^[a-f0-9]{24}$'),

    CONSTRAINT gift_credential_outbox_key_version_valid
        CHECK (encryption_key_version ~ '^[A-Za-z0-9._-]{1,32}$'),

    CONSTRAINT gift_credential_outbox_status_valid
        CHECK (
            status IN ('pending', 'processing', 'delivered', 'failed', 'expired')
        ),

    CONSTRAINT gift_credential_outbox_attempts_valid
        CHECK (attempt_count BETWEEN 0 AND 20),

    CONSTRAINT gift_credential_outbox_expiry_valid
        CHECK (expires_at > created_at),

    CONSTRAINT gift_credential_outbox_idempotency_valid
        CHECK (idempotency_key = 'gift-credentials:' || gift_id::TEXT)
);

CREATE INDEX IF NOT EXISTS idx_gift_credential_outbox_queue
ON public.gift_credential_outbox (status, available_at, created_at)
WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_gift_credential_outbox_expiry
ON public.gift_credential_outbox (expires_at)
WHERE status IN ('pending', 'processing', 'failed');

ALTER TABLE public.gift_credential_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.gift_credential_outbox
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT
ON TABLE public.gift_credential_outbox
TO service_role;

GRANT UPDATE (
    status,
    attempt_count,
    available_at,
    expires_at,
    delivered_at,
    last_error_code,
    updated_at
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
               AND NEW.status IN ('pending', 'expired') THEN
                RETURN NEW;
            END IF;

            RAISE EXCEPTION 'Invalid gift credential outbox transition: % -> %.',
                OLD.status, NEW.status;
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_gift_credential_outbox_integrity()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER gift_credential_outbox_integrity
BEFORE UPDATE ON public.gift_credential_outbox
FOR EACH ROW
EXECUTE FUNCTION private.enforce_gift_credential_outbox_integrity();

CREATE OR REPLACE FUNCTION private.set_gift_credential_outbox_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.set_gift_credential_outbox_updated_at()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER gift_credential_outbox_updated_at
BEFORE UPDATE ON public.gift_credential_outbox
FOR EACH ROW
EXECUTE FUNCTION private.set_gift_credential_outbox_updated_at();

CREATE OR REPLACE FUNCTION public.activate_paid_gift_with_credentials(
    p_gift_id UUID,
    p_reveal_pin_hash TEXT,
    p_redemption_secret_hash TEXT,
    p_payload_ciphertext TEXT,
    p_payload_nonce TEXT,
    p_encryption_key_version TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_payment public.payment_transactions%ROWTYPE;
    v_provider_code TEXT;
    v_ledger_key TEXT;
    v_ledger public.gift_value_ledger_entries%ROWTYPE;
    v_outbox public.gift_credential_outbox%ROWTYPE;
BEGIN
    IF p_gift_id IS NULL
       OR p_reveal_pin_hash IS NULL
       OR p_reveal_pin_hash !~ '^[a-f0-9]{64}$'
       OR p_redemption_secret_hash IS NULL
       OR p_redemption_secret_hash !~ '^[a-f0-9]{64}$'
       OR p_payload_ciphertext IS NULL
       OR char_length(p_payload_ciphertext) < 24
       OR p_payload_ciphertext !~ '^[A-Za-z0-9+/]+={0,2}$'
       OR p_payload_nonce IS NULL
       OR p_payload_nonce !~ '^[a-f0-9]{24}$'
       OR p_encryption_key_version IS NULL
       OR p_encryption_key_version !~ '^[A-Za-z0-9._-]{1,32}$'
    THEN
        RAISE EXCEPTION 'Gift activation credential payload is invalid.';
    END IF;

    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift was not found.';
    END IF;

    -- Repeated activation must return the existing outbox record and
    -- must never replace the already-issued hashes or encrypted payload.
    IF v_gift.status <> 'paid' THEN
        SELECT *
        INTO v_outbox
        FROM public.gift_credential_outbox o
        WHERE o.gift_id = v_gift.id;

        IF NOT FOUND
           OR v_gift.status NOT IN (
               'activated', 'delivered', 'scheduled', 'opened',
               'partially_redeemed', 'redeemed', 'expired', 'refunded'
           )
        THEN
            RAISE EXCEPTION 'Gift is not eligible for activation.';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'gift_id', v_gift.id,
            'gift_status', v_gift.status,
            'outbox_id', v_outbox.id,
            'outbox_status', v_outbox.status,
            'activated_at', v_gift.activated_at,
            'replayed', TRUE
        );
    END IF;

    IF v_gift.payment_transaction_id IS NULL THEN
        RAISE EXCEPTION 'Paid gift has no linked payment transaction.';
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payment_transactions p
    WHERE p.id = v_gift.payment_transaction_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_payment.status <> 'succeeded'
       OR v_payment.payment_purpose <> 'gift_purchase'
       OR v_payment.related_entity_type <> 'gift'
       OR v_payment.related_entity_id IS DISTINCT FROM v_gift.id
       OR v_payment.user_id IS DISTINCT FROM v_gift.sender_user_id
       OR v_payment.amount_minor IS DISTINCT FROM v_gift.original_value_minor
       OR pg_catalog.btrim(v_payment.currency_code)
            IS DISTINCT FROM pg_catalog.btrim(v_gift.currency_code)
       OR v_payment.currency_exponent IS DISTINCT FROM v_gift.currency_exponent
    THEN
        RAISE EXCEPTION 'Gift does not have a matching successful payment.';
    END IF;

    SELECT pp.provider_code
    INTO v_provider_code
    FROM public.payment_providers pp
    WHERE pp.id = v_payment.provider_id;

    IF v_provider_code = 'paystack' THEN
        v_ledger_key := 'paystack-gift-issuance:' || v_payment.id::TEXT;
    ELSIF v_provider_code = 'flutterwave' THEN
        v_ledger_key := 'flutterwave-gift-issuance:' || v_payment.id::TEXT;
    ELSE
        RAISE EXCEPTION 'Gift payment provider is not supported for activation.';
    END IF;

    SELECT *
    INTO v_ledger
    FROM public.gift_value_ledger_entries e
    WHERE e.idempotency_key = v_ledger_key
      AND e.gift_id = v_gift.id;

    IF NOT FOUND
       OR v_ledger.amount_minor IS DISTINCT FROM v_payment.amount_minor
       OR v_ledger.entry_type <> 'issuance'
       OR v_ledger.direction <> 'credit'
    THEN
        RAISE EXCEPTION 'Paid gift is missing its matching value-issuance ledger entry.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.gift_credential_outbox o
        WHERE o.gift_id = v_gift.id
    ) THEN
        RAISE EXCEPTION 'Gift credential outbox already exists for a non-activated gift.';
    END IF;

    UPDATE public.digital_gifts
    SET
        reveal_pin_hash = p_reveal_pin_hash,
        redemption_secret_hash = p_redemption_secret_hash,
        status = 'activated',
        activated_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id
      AND status = 'paid'
    RETURNING * INTO v_gift;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift activation state could not be committed.';
    END IF;

    INSERT INTO public.gift_credential_outbox (
        gift_id,
        payload_ciphertext,
        payload_nonce,
        encryption_key_version,
        status,
        idempotency_key
    )
    VALUES (
        v_gift.id,
        p_payload_ciphertext,
        p_payload_nonce,
        p_encryption_key_version,
        'pending',
        'gift-credentials:' || v_gift.id::TEXT
    )
    RETURNING * INTO v_outbox;

    RETURN pg_catalog.jsonb_build_object(
        'gift_id', v_gift.id,
        'gift_status', 'activated',
        'outbox_id', v_outbox.id,
        'outbox_status', v_outbox.status,
        'activated_at', v_gift.activated_at,
        'replayed', FALSE
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.activate_paid_gift_with_credentials(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.activate_paid_gift_with_credentials(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

COMMENT ON TABLE public.gift_credential_outbox IS
'Encrypted, retryable outbox for delivery of gift reveal and redemption credentials. Plain-text credentials are never persisted.';

COMMENT ON FUNCTION public.activate_paid_gift_with_credentials(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT
) IS
'Atomically replaces unissued gift credential hashes, transitions a successfully funded paid gift to activated, and stores only an encrypted credential delivery payload. Repeated calls return the original outbox without replacing credentials.';

DO $verification$
BEGIN
    IF pg_catalog.to_regprocedure(
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)'
    ) IS NULL THEN
        RAISE EXCEPTION 'Migration 034 verification failed: activation RPC is missing.';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 034 verification failed: service_role cannot execute activation.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 034 verification failed: untrusted roles can activate gifts.';
    END IF;

    IF pg_catalog.has_table_privilege(
        'anon',
        'public.gift_credential_outbox',
        'SELECT'
    ) OR pg_catalog.has_table_privilege(
        'authenticated',
        'public.gift_credential_outbox',
        'SELECT'
    ) THEN
        RAISE EXCEPTION 'Migration 034 verification failed: client roles can read encrypted credential outbox.';
    END IF;
END;
$verification$;

COMMIT;

-- ============================================================
-- END OF MIGRATION 034
-- ============================================================
