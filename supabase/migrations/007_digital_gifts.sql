
-- ============================================================
-- REWARIO
-- STAGE 9.8.7
-- DIGITAL GIFTS, GIFT VALUE AND GIFT CARD FOUNDATION
--
-- Migration:
-- 007_digital_gifts.sql
--
-- Establishes:
-- 1. Digital gift records
-- 2. Sender and recipient information
-- 3. Secure reveal and redemption credential hashes
-- 4. Gift-specific value accounts
-- 5. Gift value financial ledger
-- 6. Multi-currency gift value
-- 7. Atomic gift value posting
--
-- IMPORTANT:
-- Gift value is separate from Rewario Credit.
-- Gift value is also separate from reward points.
-- ============================================================


-- ============================================================
-- 1. DIGITAL GIFTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.digital_gifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Sender must have a Rewario account.
    sender_user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    -- Recipient may redeem without registering.
    recipient_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    payment_transaction_id UUID UNIQUE
        REFERENCES public.payment_transactions(id)
        ON DELETE RESTRICT,

    country_id UUID NOT NULL
        REFERENCES public.countries(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    currency_exponent SMALLINT NOT NULL
        CHECK (
            currency_exponent BETWEEN 0 AND 4
        ),

    -- Rewario's public-facing gift reference.
    -- Generated securely by the backend.
    gift_reference TEXT NOT NULL UNIQUE,

    -- Monetary value originally purchased.
    original_value_minor BIGINT NOT NULL
        CHECK (original_value_minor > 0),

    -- Current remaining gift value.
    remaining_value_minor BIGINT NOT NULL
        CHECK (remaining_value_minor >= 0),

    -- Separate reveal and redemption credentials.
    -- Store secure hashes only, never plain-text secrets.
    reveal_pin_hash TEXT NOT NULL,

    redemption_secret_hash TEXT NOT NULL,

    -- Gift message.
    sender_message TEXT NOT NULL,

    -- Optional recipient identity.
    recipient_name TEXT,

    recipient_email TEXT,

    -- WhatsApp and SMS numbers are deliberately separate.
    recipient_whatsapp_phone TEXT,

    recipient_sms_phone TEXT,

    -- Sender identity and branding.
    sender_display_mode TEXT NOT NULL DEFAULT 'named',

    sender_display_name TEXT,

    company_name TEXT,

    company_logo_url TEXT,

    -- Optional gift scheduling.
    scheduled_delivery_at TIMESTAMPTZ,

    -- Gift lifecycle.
    status TEXT NOT NULL DEFAULT 'draft',

    -- Optional expiration.
    expires_at TIMESTAMPTZ,

    activated_at TIMESTAMPTZ,

    delivered_at TIMESTAMPTZ,

    opened_at TIMESTAMPTZ,

    fully_redeemed_at TIMESTAMPTZ,

    refunded_at TIMESTAMPTZ,

    cancelled_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT digital_gift_status_valid
        CHECK (
            status IN (
                'draft',
                'payment_pending',
                'paid',
                'activated',
                'delivered',
                'scheduled',
                'opened',
                'partially_redeemed',
                'redeemed',
                'expired',
                'refunded',
                'cancelled'
            )
        ),


    CONSTRAINT digital_gift_sender_display_mode_valid
        CHECK (
            sender_display_mode IN (
                'named',
                'anonymous',
                'company'
            )
        ),


    CONSTRAINT digital_gift_remaining_value_valid
        CHECK (
            remaining_value_minor <= original_value_minor
        ),


    CONSTRAINT digital_gift_message_length_valid
        CHECK (
            char_length(sender_message) BETWEEN 1 AND 10000
        ),


    CONSTRAINT digital_gift_reference_valid
        CHECK (
            char_length(gift_reference) BETWEEN 8 AND 100
        ),


    CONSTRAINT digital_gift_reveal_hash_valid
        CHECK (
            char_length(reveal_pin_hash) >= 32
        ),


    CONSTRAINT digital_gift_redemption_hash_valid
        CHECK (
            char_length(redemption_secret_hash) >= 32
        )
);


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_sender
ON public.digital_gifts (
    sender_user_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_recipient_user
ON public.digital_gifts (
    recipient_user_id,
    created_at DESC
)
WHERE recipient_user_id IS NOT NULL;


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_status
ON public.digital_gifts (
    status,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_country_currency
ON public.digital_gifts (
    country_id,
    currency_code,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_scheduled_delivery
ON public.digital_gifts (
    scheduled_delivery_at
)
WHERE scheduled_delivery_at IS NOT NULL;


CREATE TRIGGER set_digital_gifts_updated_at
BEFORE UPDATE ON public.digital_gifts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.digital_gifts IS
'Core Rewario digital gift records, including sender, recipient, monetary value, gift credentials and lifecycle status.';


COMMENT ON COLUMN public.digital_gifts.reveal_pin_hash IS
'Secure hash of the recipient reveal PIN. Never store the original PIN.';


COMMENT ON COLUMN public.digital_gifts.redemption_secret_hash IS
'Secure hash of the separate gift redemption secret. Never store the original secret.';


COMMENT ON COLUMN public.digital_gifts.recipient_whatsapp_phone IS
'Recipient WhatsApp number. This is separate from the SMS destination.';


COMMENT ON COLUMN public.digital_gifts.recipient_sms_phone IS
'Recipient SMS destination. This is separate from the WhatsApp number.';


COMMENT ON COLUMN public.digital_gifts.remaining_value_minor IS
'Cached remaining gift value. The gift value ledger is the financial source of truth.';


-- ============================================================
-- 2. GIFT VALUE ACCOUNTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_value_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL UNIQUE
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    balance_minor BIGINT NOT NULL DEFAULT 0
        CHECK (balance_minor >= 0),

    status TEXT NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT gift_value_account_status_valid
        CHECK (
            status IN (
                'active',
                'locked',
                'closed'
            )
        ),

    CONSTRAINT gift_value_account_id_currency_unique
        UNIQUE (id, currency_code)
);


CREATE INDEX IF NOT EXISTS
idx_gift_value_accounts_status
ON public.gift_value_accounts (status);


CREATE TRIGGER set_gift_value_accounts_updated_at
BEFORE UPDATE ON public.gift_value_accounts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.gift_value_accounts IS
'Individual monetary value account belonging to each Rewario digital gift.';


-- ============================================================
-- 3. AUTOMATIC GIFT VALUE ACCOUNT CREATION
-- ============================================================

CREATE OR REPLACE FUNCTION private.create_gift_value_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN

    INSERT INTO public.gift_value_accounts (
        gift_id,
        currency_code,
        balance_minor,
        status
    )
    VALUES (
        NEW.id,
        NEW.currency_code,
        0,
        'active'
    );

    RETURN NEW;

END;
$function$;


REVOKE ALL ON FUNCTION
private.create_gift_value_account()
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
private.create_gift_value_account()
TO service_role;


CREATE TRIGGER create_gift_value_account_after_gift
AFTER INSERT ON public.digital_gifts
FOR EACH ROW
EXECUTE FUNCTION private.create_gift_value_account();


-- ============================================================
-- 4. GIFT VALUE LEDGER ENTRIES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_value_ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id UUID NOT NULL,

    gift_id UUID NOT NULL,

    currency_code CHAR(3) NOT NULL,

    entry_type TEXT NOT NULL,

    direction TEXT NOT NULL,

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    balance_after_minor BIGINT NOT NULL
        CHECK (balance_after_minor >= 0),

    idempotency_key TEXT NOT NULL UNIQUE,

    reference_type TEXT,

    reference_id UUID,

    description TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT gift_ledger_account_currency_fk
        FOREIGN KEY (account_id, currency_code)
        REFERENCES public.gift_value_accounts (
            id,
            currency_code
        )
        ON DELETE RESTRICT,

    CONSTRAINT gift_ledger_gift_fk
        FOREIGN KEY (gift_id)
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    CONSTRAINT gift_ledger_entry_type_valid
        CHECK (
            entry_type IN (
                'issuance',
                'redemption',
                'refund',
                'adjustment',
                'reversal',
                'expiry'
            )
        ),

    CONSTRAINT gift_ledger_direction_valid
        CHECK (
            direction IN (
                'credit',
                'debit'
            )
        ),

    CONSTRAINT gift_ledger_entry_direction_valid
        CHECK (
            (
                entry_type IN (
                    'issuance',
                    'refund'
                )
                AND direction = 'credit'
            )
            OR
            (
                entry_type IN (
                    'redemption',
                    'expiry'
                )
                AND direction = 'debit'
            )
            OR
            (
                entry_type IN (
                    'adjustment',
                    'reversal'
                )
            )
        ),

    CONSTRAINT gift_ledger_metadata_object_valid
        CHECK (
            jsonb_typeof(metadata) = 'object'
        )
);


CREATE INDEX IF NOT EXISTS
idx_gift_value_ledger_account
ON public.gift_value_ledger_entries (
    account_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_value_ledger_gift
ON public.gift_value_ledger_entries (
    gift_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_value_ledger_reference
ON public.gift_value_ledger_entries (
    reference_type,
    reference_id
)
WHERE reference_id IS NOT NULL;


COMMENT ON TABLE public.gift_value_ledger_entries IS
'Append-only financial history of all monetary value movements belonging to digital gifts.';


-- ============================================================
-- 5. ATOMIC GIFT VALUE LEDGER POSTING FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.post_gift_value_ledger_entry(
    p_account_id UUID,
    p_gift_id UUID,
    p_entry_type TEXT,
    p_direction TEXT,
    p_amount_minor BIGINT,
    p_idempotency_key TEXT,
    p_reference_type TEXT DEFAULT NULL,
    p_reference_id UUID DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_created_by UUID DEFAULT NULL
)
RETURNS public.gift_value_ledger_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE

    v_account public.gift_value_accounts%ROWTYPE;

    v_existing public.gift_value_ledger_entries%ROWTYPE;

    v_entry public.gift_value_ledger_entries%ROWTYPE;

    v_new_balance BIGINT;

BEGIN

    -- --------------------------------------------------------
    -- 1. Validate required input
    -- --------------------------------------------------------

    IF p_account_id IS NULL
       OR p_gift_id IS NULL
       OR p_entry_type IS NULL
       OR p_direction IS NULL
       OR p_amount_minor IS NULL
       OR p_idempotency_key IS NULL
    THEN
        RAISE EXCEPTION 'Required gift ledger parameters are missing';
    END IF;


    IF p_amount_minor <= 0 THEN
        RAISE EXCEPTION 'Gift ledger amount must be greater than zero';
    END IF;


    IF pg_catalog.length(
        pg_catalog.btrim(p_idempotency_key)
    ) = 0 THEN
        RAISE EXCEPTION 'Idempotency key cannot be empty';
    END IF;


    IF pg_catalog.length(p_idempotency_key) > 200 THEN
        RAISE EXCEPTION 'Idempotency key is too long';
    END IF;


    IF p_metadata IS NULL
       OR pg_catalog.jsonb_typeof(p_metadata) <> 'object'
    THEN
        RAISE EXCEPTION 'Gift ledger metadata must be a JSON object';
    END IF;


    -- --------------------------------------------------------
    -- 2. Validate ledger entry type and direction
    -- --------------------------------------------------------

    IF NOT (
        (
            p_entry_type IN (
                'issuance',
                'refund'
            )
            AND p_direction = 'credit'
        )
        OR
        (
            p_entry_type IN (
                'redemption',
                'expiry'
            )
            AND p_direction = 'debit'
        )
        OR
        (
            p_entry_type IN (
                'adjustment',
                'reversal'
            )
            AND p_direction IN (
                'credit',
                'debit'
            )
        )
    )
    THEN
        RAISE EXCEPTION 'Invalid gift ledger entry type and direction';
    END IF;


    -- --------------------------------------------------------
    -- 3. Serialize requests using the same idempotency key
    -- --------------------------------------------------------

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            p_idempotency_key,
            0
        )
    );


    SELECT *
    INTO v_existing
    FROM public.gift_value_ledger_entries
    WHERE idempotency_key = p_idempotency_key;


    IF FOUND THEN

        IF v_existing.account_id <> p_account_id
           OR v_existing.gift_id <> p_gift_id
           OR v_existing.amount_minor <> p_amount_minor
           OR v_existing.entry_type <> p_entry_type
           OR v_existing.direction <> p_direction
        THEN
            RAISE EXCEPTION 'Idempotency key was already used with different gift ledger parameters';
        END IF;

        RETURN v_existing;

    END IF;


    -- --------------------------------------------------------
    -- 4. Lock and validate gift value account
    -- --------------------------------------------------------

    SELECT *
    INTO v_account
    FROM public.gift_value_accounts
    WHERE id = p_account_id
      AND gift_id = p_gift_id
    FOR UPDATE;


    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift value account not found';
    END IF;


    IF v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Gift value account is not active';
    END IF;


    -- --------------------------------------------------------
    -- 5. Calculate new balance
    -- --------------------------------------------------------

    IF p_direction = 'credit' THEN

        v_new_balance :=
            v_account.balance_minor + p_amount_minor;

    ELSE

        IF v_account.balance_minor < p_amount_minor THEN
            RAISE EXCEPTION 'Insufficient gift value balance';
        END IF;

        v_new_balance :=
            v_account.balance_minor - p_amount_minor;

    END IF;


    -- --------------------------------------------------------
    -- 6. Update gift value account
    -- --------------------------------------------------------

    UPDATE public.gift_value_accounts
    SET
        balance_minor = v_new_balance,
        updated_at = pg_catalog.now()
    WHERE id = p_account_id;


    -- --------------------------------------------------------
    -- 7. Update cached gift remaining value
    -- --------------------------------------------------------

    UPDATE public.digital_gifts
    SET
        remaining_value_minor = v_new_balance,
        updated_at = pg_catalog.now()
    WHERE id = p_gift_id;


    -- --------------------------------------------------------
    -- 8. Insert immutable financial ledger entry
    -- --------------------------------------------------------

    INSERT INTO public.gift_value_ledger_entries (
        account_id,
        gift_id,
        currency_code,
        entry_type,
        direction,
        amount_minor,
        balance_after_minor,
        idempotency_key,
        reference_type,
        reference_id,
        description,
        metadata,
        created_by
    )
    VALUES (
        p_account_id,
        p_gift_id,
        v_account.currency_code,
        p_entry_type,
        p_direction,
        p_amount_minor,
        v_new_balance,
        p_idempotency_key,
        p_reference_type,
        p_reference_id,
        p_description,
        p_metadata,
        p_created_by
    )
    RETURNING *
    INTO v_entry;


    RETURN v_entry;

END;

$function$;


REVOKE ALL ON FUNCTION
public.post_gift_value_ledger_entry(
    UUID,
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    JSONB,
    UUID
)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
public.post_gift_value_ledger_entry(
    UUID,
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    JSONB,
    UUID
)
TO service_role;


COMMENT ON FUNCTION public.post_gift_value_ledger_entry(
    UUID,
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    JSONB,
    UUID
)
IS
'Atomically posts gift value credits or debits, protects against duplicate requests and maintains the gift value balance.';


-- ============================================================
-- 6. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.digital_gifts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_value_accounts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_value_ledger_entries
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 7. REMOVE DEFAULT CLIENT ACCESS
-- ============================================================

REVOKE ALL ON TABLE public.digital_gifts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_value_accounts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_value_ledger_entries
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 8. TRUSTED BACKEND ACCESS
-- ============================================================

GRANT SELECT, INSERT, UPDATE
ON TABLE public.digital_gifts
TO service_role;


GRANT SELECT
ON TABLE public.gift_value_accounts
TO service_role;


GRANT SELECT
ON TABLE public.gift_value_ledger_entries
TO service_role;


-- Gift value account balances and ledger entries must be
-- modified through the secure ledger posting function.
--
-- Do not grant direct INSERT, UPDATE or DELETE access
-- to application clients.
--
-- Do not grant direct DELETE access to gift records.
-- ============================================================


-- ============================================================
-- 9. FINAL SECURITY NOTES
-- ============================================================

-- 1. The reveal PIN is never stored in plain text.
--
-- 2. The redemption secret is never stored in plain text.
--
-- 3. Credential verification belongs in secure Edge Functions.
--
-- 4. Gift value is independent of ordinary Rewario Credit.
--
-- 5. Gift value is independent of reward points.
--
-- 6. All monetary values are stored in currency minor units.
--
-- 7. Gift value movements must use the atomic ledger function.
--
-- 8. Recipients do not need authenticated Rewario accounts.
--
-- 9. A gift's original value and remaining value are distinct.
--
-- 10. Redemption must never exceed the remaining gift value.
--
-- 11. Gift value and gift status transitions must be validated
--     by secure backend operations.
--
-- 12. The gift ledger is the financial source of truth.
--
-- 13. Actual gift activation and payment confirmation will be
--     connected through secure payment Edge Functions.
--
-- 14. Gift reveal, redemption choices and redemption processing
--     will be developed in their appropriate subsequent stages.


-- ============================================================
-- END OF STAGE 9.8.7
-- ============================================================

