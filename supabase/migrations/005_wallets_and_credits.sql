
-- ============================================================
-- REWARIO
-- MIGRATION 005
-- WALLETS, CREDIT ACCOUNTS AND FINANCIAL LEDGERS
-- ============================================================

-- ============================================================
-- 1. CUSTOMER CREDIT ACCOUNTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.credit_accounts (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    account_type TEXT NOT NULL,

    currency_code CHAR(3) NOT NULL DEFAULT 'NGN',

    available_balance_minor BIGINT NOT NULL DEFAULT 0,

    status TEXT NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT credit_accounts_valid_type
        CHECK (
            account_type IN (
                'general',
                'gift_only'
            )
        ),

    CONSTRAINT credit_accounts_valid_currency
        CHECK (
            currency_code ~ '^[A-Z]{3}$'
        ),

    CONSTRAINT credit_accounts_nonnegative_balance
        CHECK (
            available_balance_minor >= 0
        ),

    CONSTRAINT credit_accounts_valid_status
        CHECK (
            status IN (
                'active',
                'suspended',
                'closed'
            )
        ),

    CONSTRAINT credit_accounts_user_type_currency_unique
        UNIQUE (
            user_id,
            account_type,
            currency_code
        ),

    CONSTRAINT credit_accounts_id_user_unique
        UNIQUE (
            id,
            user_id
        )
);

CREATE INDEX IF NOT EXISTS
    credit_accounts_user_id_idx
ON public.credit_accounts (user_id);

CREATE INDEX IF NOT EXISTS
    credit_accounts_status_idx
ON public.credit_accounts (status);


-- ============================================================
-- 2. CREDIT LEDGER ENTRIES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.credit_ledger_entries (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),

    account_id UUID NOT NULL,

    user_id UUID NOT NULL,

    entry_type TEXT NOT NULL,

    direction TEXT NOT NULL,

    amount_minor BIGINT NOT NULL,

    currency_code CHAR(3) NOT NULL,

    balance_after_minor BIGINT NOT NULL,

    idempotency_key TEXT NOT NULL UNIQUE,

    reference_type TEXT,

    reference_id TEXT,

    description TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT credit_ledger_account_user_fk
        FOREIGN KEY (
            account_id,
            user_id
        )
        REFERENCES public.credit_accounts (
            id,
            user_id
        )
        ON DELETE RESTRICT,

    CONSTRAINT credit_ledger_valid_entry_type
        CHECK (
            entry_type IN (
                'top_up',
                'gift_credit',
                'purchase',
                'refund',
                'manual_adjustment',
                'transfer_in',
                'transfer_out'
            )
        ),

    CONSTRAINT credit_ledger_valid_direction
        CHECK (
            direction IN (
                'credit',
                'debit'
            )
        ),

    CONSTRAINT credit_ledger_positive_amount
        CHECK (
            amount_minor > 0
        ),

    CONSTRAINT credit_ledger_nonnegative_balance
        CHECK (
            balance_after_minor >= 0
        ),

    CONSTRAINT credit_ledger_valid_currency
        CHECK (
            currency_code ~ '^[A-Z]{3}$'
        ),

    CONSTRAINT credit_ledger_metadata_object
        CHECK (
            pg_catalog.jsonb_typeof(metadata) = 'object'
        ),

    CONSTRAINT credit_ledger_idempotency_not_empty
        CHECK (
            pg_catalog.length(
                pg_catalog.btrim(idempotency_key)
            ) > 0
        )
);

CREATE INDEX IF NOT EXISTS
    credit_ledger_account_id_idx
ON public.credit_ledger_entries (
    account_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS
    credit_ledger_user_id_idx
ON public.credit_ledger_entries (
    user_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS
    credit_ledger_reference_idx
ON public.credit_ledger_entries (
    reference_type,
    reference_id
);


-- ============================================================
-- 3. ACCOUNT UPDATED_AT TRIGGER
-- ============================================================

DROP TRIGGER IF EXISTS
    credit_accounts_set_updated_at
ON public.credit_accounts;

CREATE TRIGGER credit_accounts_set_updated_at
BEFORE UPDATE ON public.credit_accounts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 4. AUTOMATIC CREDIT ACCOUNT CREATION
-- ============================================================

CREATE OR REPLACE FUNCTION private.create_default_credit_accounts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

BEGIN

    INSERT INTO public.credit_accounts (
        user_id,
        account_type,
        currency_code
    )
    VALUES
    (
        NEW.id,
        'general',
        'NGN'
    ),
    (
        NEW.id,
        'gift_only',
        'NGN'
    )
    ON CONFLICT (
        user_id,
        account_type,
        currency_code
    )
    DO NOTHING;

    RETURN NEW;

END;

$function$;

REVOKE ALL ON FUNCTION
    private.create_default_credit_accounts()
FROM PUBLIC;

REVOKE ALL ON FUNCTION
    private.create_default_credit_accounts()
FROM anon;

REVOKE ALL ON FUNCTION
    private.create_default_credit_accounts()
FROM authenticated;


-- ============================================================
-- 5. CREDIT ACCOUNT CREATION TRIGGER
-- ============================================================

DROP TRIGGER IF EXISTS
    on_auth_user_created_credit_accounts
ON auth.users;

CREATE TRIGGER on_auth_user_created_credit_accounts
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.create_default_credit_accounts();


-- ============================================================
-- 6. BACKFILL EXISTING CUSTOMER ACCOUNTS
-- ============================================================

INSERT INTO public.credit_accounts (
    user_id,
    account_type,
    currency_code
)
SELECT
    u.id,
    account_types.account_type,
    'NGN'
FROM auth.users AS u
CROSS JOIN (
    VALUES
        ('general'),
        ('gift_only')
) AS account_types(account_type)
ON CONFLICT (
    user_id,
    account_type,
    currency_code
)
DO NOTHING;


-- ============================================================
-- 7. SECURE CREDIT LEDGER POSTING FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.post_credit_ledger_entry(
    p_account_id UUID,
    p_entry_type TEXT,
    p_direction TEXT,
    p_amount_minor BIGINT,
    p_idempotency_key TEXT,
    p_reference_type TEXT DEFAULT NULL,
    p_reference_id TEXT DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_created_by UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE

    v_account public.credit_accounts%ROWTYPE;

    v_existing public.credit_ledger_entries%ROWTYPE;

    v_new_balance BIGINT;

    v_entry_id UUID;

BEGIN

    -- Validate the account identifier.

    IF p_account_id IS NULL THEN
        RAISE EXCEPTION 'Credit account is required.';
    END IF;


    -- Validate the transaction amount.

    IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
        RAISE EXCEPTION 'Transaction amount must be positive.';
    END IF;


    -- Validate the idempotency key.

    IF p_idempotency_key IS NULL
       OR pg_catalog.length(
            pg_catalog.btrim(p_idempotency_key)
       ) = 0 THEN

        RAISE EXCEPTION 'A valid idempotency key is required.';

    END IF;


    -- Validate the entry type.

    IF p_entry_type NOT IN (
        'top_up',
        'gift_credit',
        'purchase',
        'refund',
        'manual_adjustment',
        'transfer_in',
        'transfer_out'
    ) THEN

        RAISE EXCEPTION 'Invalid credit ledger entry type.';

    END IF;


    -- Validate the transaction direction.

    IF p_direction NOT IN (
        'credit',
        'debit'
    ) THEN

        RAISE EXCEPTION 'Invalid credit ledger direction.';

    END IF;


    -- Validate transaction metadata.

    IF p_metadata IS NULL
       OR pg_catalog.jsonb_typeof(p_metadata) <> 'object' THEN

        RAISE EXCEPTION 'Transaction metadata must be a JSON object.';

    END IF;


    -- Lock the account to prevent concurrent balance changes.

    SELECT *
    INTO v_account
    FROM public.credit_accounts
    WHERE id = p_account_id
    FOR UPDATE;


    IF NOT FOUND THEN
        RAISE EXCEPTION 'Credit account does not exist.';
    END IF;


    -- Check the idempotency key before posting.

    SELECT *
    INTO v_existing
    FROM public.credit_ledger_entries
    WHERE idempotency_key = p_idempotency_key;


    IF FOUND THEN

        -- Reusing a key for a different transaction is forbidden.

        IF v_existing.account_id <> p_account_id
           OR v_existing.entry_type <> p_entry_type
           OR v_existing.direction <> p_direction
           OR v_existing.amount_minor <> p_amount_minor THEN

            RAISE EXCEPTION
                'Idempotency key already belongs to a different transaction.';

        END IF;

        -- Return the original transaction identifier.

        RETURN v_existing.id;

    END IF;


    -- Only active accounts may receive new transactions.

    IF v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Credit account is not active.';
    END IF;


    -- Calculate the new balance.

    IF p_direction = 'credit' THEN

        IF v_account.available_balance_minor >
           9223372036854775807 - p_amount_minor THEN

            RAISE EXCEPTION 'Credit balance limit exceeded.';

        END IF;

        v_new_balance :=
            v_account.available_balance_minor + p_amount_minor;

    ELSE

        IF v_account.available_balance_minor < p_amount_minor THEN
            RAISE EXCEPTION 'Insufficient Rewario Credit balance.';
        END IF;

        v_new_balance :=
            v_account.available_balance_minor - p_amount_minor;

    END IF;


    -- Update the account balance.

    UPDATE public.credit_accounts
    SET available_balance_minor = v_new_balance
    WHERE id = p_account_id;


    -- Record the immutable financial transaction.

    INSERT INTO public.credit_ledger_entries (
        account_id,
        user_id,
        entry_type,
        direction,
        amount_minor,
        currency_code,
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
        v_account.user_id,
        p_entry_type,
        p_direction,
        p_amount_minor,
        v_account.currency_code,
        v_new_balance,
        p_idempotency_key,
        p_reference_type,
        p_reference_id,
        p_description,
        p_metadata,
        p_created_by
    )
    RETURNING id INTO v_entry_id;


    RETURN v_entry_id;

END;

$function$;


-- ============================================================
-- 8. SECURE FUNCTION EXECUTION PERMISSIONS
-- ============================================================

REVOKE ALL ON FUNCTION public.post_credit_ledger_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    UUID
)
FROM PUBLIC;

REVOKE ALL ON FUNCTION public.post_credit_ledger_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    UUID
)
FROM anon;

REVOKE ALL ON FUNCTION public.post_credit_ledger_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    UUID
)
FROM authenticated;

GRANT EXECUTE ON FUNCTION public.post_credit_ledger_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    UUID
)
TO service_role;


-- ============================================================
-- 9. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.credit_accounts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.credit_ledger_entries
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 10. RESTRICT DIRECT ACCOUNT ACCESS
-- ============================================================

REVOKE ALL ON TABLE
    public.credit_accounts
FROM PUBLIC;

REVOKE ALL ON TABLE
    public.credit_accounts
FROM anon;

REVOKE ALL ON TABLE
    public.credit_accounts
FROM authenticated;


-- Trusted backend may read accounts and manage account status.
GRANT SELECT ON TABLE
    public.credit_accounts
TO service_role;

GRANT UPDATE (status) ON TABLE
    public.credit_accounts
TO service_role;


-- ============================================================
-- 11. PROTECT THE FINANCIAL LEDGER
-- ============================================================

REVOKE ALL ON TABLE
    public.credit_ledger_entries
FROM PUBLIC;

REVOKE ALL ON TABLE
    public.credit_ledger_entries
FROM anon;

REVOKE ALL ON TABLE
    public.credit_ledger_entries
FROM authenticated;


-- Trusted backend may read ledger records.
-- New financial entries must use the secure posting function.
-- Direct ledger updates and deletions are prohibited.

GRANT SELECT ON TABLE
    public.credit_ledger_entries
TO service_role;


-- ============================================================
-- 12. DATABASE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.credit_accounts IS
'Stores separate Rewario Credit accounts for general and gift-only usage. Monetary balances are stored in minor currency units.';

COMMENT ON TABLE public.credit_ledger_entries IS
'Append-only financial ledger recording every Rewario Credit movement and resulting account balance.';

COMMENT ON COLUMN public.credit_accounts.available_balance_minor IS
'Available account balance stored in minor currency units. For NGN, one naira equals 100 kobo.';

COMMENT ON COLUMN public.credit_accounts.account_type IS
'general permits eligible general Rewario Credit usage; gift_only restricts credit to eligible gifting operations enforced by trusted backend services.';

COMMENT ON COLUMN public.credit_ledger_entries.idempotency_key IS
'Unique transaction key used to prevent duplicate financial postings.';

COMMENT ON COLUMN public.credit_ledger_entries.balance_after_minor IS
'Account balance immediately after the recorded financial transaction.';

COMMENT ON FUNCTION public.post_credit_ledger_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    TEXT,
    TEXT,
    JSONB,
    UUID
) IS
'Trusted backend-only atomic Rewario Credit posting function. Locks accounts, checks balances, prevents duplicate postings and records immutable ledger entries.';


-- ============================================================
-- END OF MIGRATION 005
-- REWARIO WALLETS AND CREDIT LEDGERS
-- ============================================================

