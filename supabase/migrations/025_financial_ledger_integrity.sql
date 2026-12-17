
-- ============================================================
-- REWARIO
-- MIGRATION 025
-- FINANCIAL LEDGER INTEGRITY CORRECTIONS
-- ============================================================
--
-- Purpose:
-- 1. Enforce valid Rewario Credit transaction directions.
-- 2. Strengthen Rewario Credit idempotency matching.
-- 3. Enforce valid reward-points transaction directions.
-- 4. Protect reward balances and lifetime counters from overflow.
-- 5. Restrict direct service_role modification of reward ledgers.
-- 6. Restrict direct modification of reward account balances.
--
-- Existing financial history is preserved.
-- Existing incompatible records cause this migration to stop.
--
-- ============================================================


-- ============================================================
-- 1. CHECK EXISTING CREDIT LEDGER RECORDS
-- ============================================================

DO $$
DECLARE
    v_count BIGINT;
BEGIN

    SELECT COUNT(*)
    INTO v_count
    FROM public.credit_ledger_entries
    WHERE NOT (
        (entry_type IN (
            'top_up',
            'gift_credit',
            'refund',
            'transfer_in'
        ) AND direction = 'credit')

        OR

        (entry_type IN (
            'purchase',
            'transfer_out'
        ) AND direction = 'debit')

        OR

        entry_type = 'manual_adjustment'
    );

    IF v_count > 0 THEN
        RAISE EXCEPTION
            'Migration 025 stopped: % existing credit ledger entries have invalid type/direction combinations. Review them before applying this migration.',
            v_count;
    END IF;

END;
$$;


-- ============================================================
-- 2. ENFORCE CREDIT LEDGER TYPE/DIRECTION COMBINATIONS
-- ============================================================

ALTER TABLE public.credit_ledger_entries
ADD CONSTRAINT credit_ledger_valid_type_direction
CHECK (
    (
        entry_type IN (
            'top_up',
            'gift_credit',
            'refund',
            'transfer_in'
        )
        AND direction = 'credit'
    )
    OR
    (
        entry_type IN (
            'purchase',
            'transfer_out'
        )
        AND direction = 'debit'
    )
    OR
    entry_type = 'manual_adjustment'
)
NOT VALID;

ALTER TABLE public.credit_ledger_entries
VALIDATE CONSTRAINT credit_ledger_valid_type_direction;


-- ============================================================
-- 3. REPLACE REWARIO CREDIT POSTING FUNCTION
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

    -- Validate account.

    IF p_account_id IS NULL THEN
        RAISE EXCEPTION 'Credit account is required.';
    END IF;


    -- Validate amount.

    IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
        RAISE EXCEPTION 'Transaction amount must be positive.';
    END IF;


    -- Validate idempotency key.

    IF p_idempotency_key IS NULL
       OR pg_catalog.length(
           pg_catalog.btrim(p_idempotency_key)
       ) = 0 THEN

        RAISE EXCEPTION 'A valid idempotency key is required.';

    END IF;


    -- Validate transaction type and direction together.

    IF p_entry_type IS NULL OR p_direction IS NULL THEN
        RAISE EXCEPTION
            'Transaction type and direction are required.';
    END IF;


    IF NOT (
        (
            p_entry_type IN (
                'top_up',
                'gift_credit',
                'refund',
                'transfer_in'
            )
            AND p_direction = 'credit'
        )
        OR
        (
            p_entry_type IN (
                'purchase',
                'transfer_out'
            )
            AND p_direction = 'debit'
        )
        OR
        (
            p_entry_type = 'manual_adjustment'
            AND p_direction IN ('credit', 'debit')
        )
    ) THEN

        RAISE EXCEPTION
            'Invalid Rewario Credit transaction type and direction combination.';

    END IF;


    -- Validate metadata.

    IF p_metadata IS NULL
       OR pg_catalog.jsonb_typeof(p_metadata) <> 'object' THEN

        RAISE EXCEPTION
            'Transaction metadata must be a JSON object.';

    END IF;


    -- Lock account.

    SELECT *
    INTO v_account
    FROM public.credit_accounts
    WHERE id = p_account_id
    FOR UPDATE;


    IF NOT FOUND THEN
        RAISE EXCEPTION 'Credit account does not exist.';
    END IF;


    -- Check existing idempotency key.

    SELECT *
    INTO v_existing
    FROM public.credit_ledger_entries
    WHERE idempotency_key = p_idempotency_key;


    IF FOUND THEN

        IF v_existing.account_id
                IS DISTINCT FROM p_account_id

           OR v_existing.entry_type
                IS DISTINCT FROM p_entry_type

           OR v_existing.direction
                IS DISTINCT FROM p_direction

           OR v_existing.amount_minor
                IS DISTINCT FROM p_amount_minor

           OR v_existing.reference_type
                IS DISTINCT FROM p_reference_type

           OR v_existing.reference_id
                IS DISTINCT FROM p_reference_id

           OR v_existing.metadata
                IS DISTINCT FROM p_metadata THEN

            RAISE EXCEPTION
                'Idempotency key already belongs to a different credit transaction.';

        END IF;

        RETURN v_existing.id;

    END IF;


    -- Only active accounts can receive new transactions.

    IF v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Credit account is not active.';
    END IF;


    -- Calculate new balance safely.

    IF p_direction = 'credit' THEN

        IF v_account.available_balance_minor >
           9223372036854775807 - p_amount_minor THEN

            RAISE EXCEPTION
                'Credit balance limit exceeded.';

        END IF;

        v_new_balance :=
            v_account.available_balance_minor + p_amount_minor;

    ELSE

        IF v_account.available_balance_minor < p_amount_minor THEN

            RAISE EXCEPTION
                'Insufficient Rewario Credit balance.';

        END IF;

        v_new_balance :=
            v_account.available_balance_minor - p_amount_minor;

    END IF;


    -- Update account balance.

    UPDATE public.credit_accounts
    SET available_balance_minor = v_new_balance
    WHERE id = p_account_id;


    -- Insert immutable financial record.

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


-- Preserve backend-only execution permissions.

REVOKE ALL ON FUNCTION public.post_credit_ledger_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, TEXT, TEXT, JSONB, UUID
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.post_credit_ledger_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, TEXT, TEXT, JSONB, UUID
)
TO service_role;


-- ============================================================
-- 4. CHECK EXISTING REWARD LEDGER RECORDS
-- ============================================================

DO $$
DECLARE
    v_count BIGINT;
BEGIN

    SELECT COUNT(*)
    INTO v_count
    FROM public.reward_points_ledger
    WHERE NOT (
        (
            entry_type IN (
                'purchase_earning',
                'gift_earning',
                'referral_reward',
                'campaign_bonus',
                'activity_reward'
            )
            AND direction = 'credit'
        )
        OR
        (
            entry_type IN (
                'redemption',
                'expiration'
            )
            AND direction = 'debit'
        )
        OR
        (
            entry_type IN (
                'manual_adjustment',
                'reversal'
            )
            AND direction IN ('credit', 'debit')
        )
    );

    IF v_count > 0 THEN

        RAISE EXCEPTION
            'Migration 025 stopped: % existing reward ledger entries have invalid type/direction combinations. Review them before applying this migration.',
            v_count;

    END IF;

END;
$$;


-- ============================================================
-- 5. ENFORCE REWARD LEDGER TYPE/DIRECTION COMBINATIONS
-- ============================================================

ALTER TABLE public.reward_points_ledger
ADD CONSTRAINT reward_ledger_valid_type_direction
CHECK (
    (
        entry_type IN (
            'purchase_earning',
            'gift_earning',
            'referral_reward',
            'campaign_bonus',
            'activity_reward'
        )
        AND direction = 'credit'
    )
    OR
    (
        entry_type IN (
            'redemption',
            'expiration'
        )
        AND direction = 'debit'
    )
    OR
    (
        entry_type IN (
            'manual_adjustment',
            'reversal'
        )
        AND direction IN ('credit', 'debit')
    )
)
NOT VALID;

ALTER TABLE public.reward_points_ledger
VALIDATE CONSTRAINT reward_ledger_valid_type_direction;


-- ============================================================
-- 6. REPLACE REWARD POINTS POSTING FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.post_reward_points_entry(
    p_user_id UUID,
    p_entry_type TEXT,
    p_direction TEXT,
    p_points BIGINT,
    p_idempotency_key TEXT,
    p_source_type TEXT DEFAULT NULL,
    p_source_id UUID DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_expires_at TIMESTAMPTZ DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$

DECLARE
    v_account public.reward_accounts%ROWTYPE;
    v_existing public.reward_points_ledger%ROWTYPE;
    v_entry_id UUID;
    v_new_balance BIGINT;

BEGIN

    -- Validate user.

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'User ID is required.';
    END IF;


    -- Validate points.

    IF p_points IS NULL OR p_points <= 0 THEN
        RAISE EXCEPTION
            'Points must be greater than zero.';
    END IF;


    -- Validate idempotency key.

    IF p_idempotency_key IS NULL
       OR pg_catalog.length(
           pg_catalog.btrim(p_idempotency_key)
       ) = 0 THEN

        RAISE EXCEPTION
            'Idempotency key is required.';

    END IF;


    -- Validate transaction type and direction together.

    IF p_entry_type IS NULL OR p_direction IS NULL THEN
        RAISE EXCEPTION
            'Reward entry type and direction are required.';
    END IF;


    IF NOT (
        (
            p_entry_type IN (
                'purchase_earning',
                'gift_earning',
                'referral_reward',
                'campaign_bonus',
                'activity_reward'
            )
            AND p_direction = 'credit'
        )
        OR
        (
            p_entry_type IN (
                'redemption',
                'expiration'
            )
            AND p_direction = 'debit'
        )
        OR
        (
            p_entry_type IN (
                'manual_adjustment',
                'reversal'
            )
            AND p_direction IN ('credit', 'debit')
        )
    ) THEN

        RAISE EXCEPTION
            'Invalid reward entry type and direction combination.';

    END IF;


    -- Normalise null metadata.

    IF p_metadata IS NULL THEN
        p_metadata := '{}'::JSONB;
    END IF;


    IF pg_catalog.jsonb_typeof(p_metadata) <> 'object' THEN
        RAISE EXCEPTION
            'Reward metadata must be a JSON object.';
    END IF;


    -- Serialise postings for this user.

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            p_user_id::TEXT || ':reward_points',
            0
        )
    );


    -- Create account when needed.

    INSERT INTO public.reward_accounts (user_id)
    VALUES (p_user_id)
    ON CONFLICT (user_id) DO NOTHING;


    -- Lock account.

    SELECT *
    INTO v_account
    FROM public.reward_accounts
    WHERE user_id = p_user_id
    FOR UPDATE;


    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Reward account could not be created.';
    END IF;


    IF v_account.account_status <> 'active' THEN
        RAISE EXCEPTION
            'Reward account is not active.';
    END IF;


    -- Check existing idempotency key.

    SELECT *
    INTO v_existing
    FROM public.reward_points_ledger
    WHERE reward_account_id = v_account.id
      AND idempotency_key = p_idempotency_key;


    IF FOUND THEN

        IF v_existing.entry_type
                IS NOT DISTINCT FROM p_entry_type

           AND v_existing.direction
                IS NOT DISTINCT FROM p_direction

           AND v_existing.points
                IS NOT DISTINCT FROM p_points

           AND v_existing.source_type
                IS NOT DISTINCT FROM p_source_type

           AND v_existing.source_id
                IS NOT DISTINCT FROM p_source_id

           AND v_existing.expires_at
                IS NOT DISTINCT FROM p_expires_at

           AND v_existing.metadata
                IS NOT DISTINCT FROM p_metadata THEN

            RETURN v_existing.id;

        ELSE

            RAISE EXCEPTION
                'Idempotency key has already been used with different reward transaction data.';

        END IF;

    END IF;


    -- Calculate new points balance safely.

    IF p_direction = 'credit' THEN

        IF v_account.points_balance >
           9223372036854775807 - p_points THEN

            RAISE EXCEPTION
                'Reward points balance limit exceeded.';

        END IF;

        v_new_balance :=
            v_account.points_balance + p_points;

    ELSE

        IF v_account.points_balance < p_points THEN

            RAISE EXCEPTION
                'Insufficient reward points.';

        END IF;

        v_new_balance :=
            v_account.points_balance - p_points;

    END IF;


    -- Protect lifetime earned counter.

    IF p_direction = 'credit'
       AND v_account.lifetime_points_earned >
           9223372036854775807 - p_points THEN

        RAISE EXCEPTION
            'Lifetime reward points earned limit exceeded.';

    END IF;


    -- Protect lifetime redeemed counter.

    IF p_entry_type = 'redemption'
       AND p_direction = 'debit'
       AND v_account.lifetime_points_redeemed >
           9223372036854775807 - p_points THEN

        RAISE EXCEPTION
            'Lifetime reward points redeemed limit exceeded.';

    END IF;


    -- Insert reward ledger entry.

    INSERT INTO public.reward_points_ledger (
        reward_account_id,
        user_id,
        entry_type,
        direction,
        points,
        balance_after,
        source_type,
        source_id,
        idempotency_key,
        description,
        expires_at,
        metadata
    )
    VALUES (
        v_account.id,
        p_user_id,
        p_entry_type,
        p_direction,
        p_points,
        v_new_balance,
        p_source_type,
        p_source_id,
        p_idempotency_key,
        p_description,
        p_expires_at,
        p_metadata
    )
    RETURNING id INTO v_entry_id;


    -- Update account counters atomically.

    UPDATE public.reward_accounts
    SET
        points_balance = v_new_balance,

        lifetime_points_earned =
            CASE
                WHEN p_direction = 'credit'
                THEN lifetime_points_earned + p_points
                ELSE lifetime_points_earned
            END,

        lifetime_points_redeemed =
            CASE
                WHEN p_entry_type = 'redemption'
                     AND p_direction = 'debit'
                THEN lifetime_points_redeemed + p_points
                ELSE lifetime_points_redeemed
            END,

        updated_at = pg_catalog.now()

    WHERE id = v_account.id;


    RETURN v_entry_id;

END;

$function$;


-- Preserve backend-only execution permissions.

REVOKE ALL ON FUNCTION public.post_reward_points_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, UUID, TEXT, TIMESTAMPTZ, JSONB
)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.post_reward_points_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, UUID, TEXT, TIMESTAMPTZ, JSONB
)
TO service_role;


-- ============================================================
-- 7. RESTRICT DIRECT REWARD LEDGER WRITES
-- ============================================================

-- Remove all direct service_role table privileges.

REVOKE ALL ON TABLE public.reward_points_ledger
FROM service_role;


-- Backend may read ledger records.
-- New entries must use post_reward_points_entry().

GRANT SELECT ON TABLE public.reward_points_ledger
TO service_role;


-- ============================================================
-- 8. RESTRICT DIRECT REWARD BALANCE MODIFICATION
-- ============================================================

-- Remove broad service_role access to reward accounts.

REVOKE ALL ON TABLE public.reward_accounts
FROM service_role;


-- Backend may read reward accounts.

GRANT SELECT ON TABLE public.reward_accounts
TO service_role;


-- Backend may change account status only.
-- Balance and lifetime counters remain controlled by
-- the SECURITY DEFINER posting function.

GRANT UPDATE (account_status)
ON TABLE public.reward_accounts
TO service_role;


-- ============================================================
-- 9. VERIFY FUNCTION EXECUTION PRIVILEGES
-- ============================================================

DO $$
BEGIN

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.post_credit_ledger_entry(uuid,text,text,bigint,text,text,text,text,jsonb,uuid)',
        'EXECUTE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: service_role cannot execute the credit posting function.';

    END IF;


    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.post_reward_points_entry(uuid,text,text,bigint,text,text,uuid,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: service_role cannot execute the reward posting function.';

    END IF;


    IF pg_catalog.has_function_privilege(
        'anon',
        'public.post_credit_ledger_entry(uuid,text,text,bigint,text,text,text,text,jsonb,uuid)',
        'EXECUTE'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: anon can execute credit posting.';

    END IF;


    IF pg_catalog.has_function_privilege(
        'authenticated',
        'public.post_reward_points_entry(uuid,text,text,bigint,text,text,uuid,text,timestamp with time zone,jsonb)',
        'EXECUTE'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: authenticated can execute reward posting.';

    END IF;


    RAISE NOTICE
        'Posting function permission verification passed.';

END;
$$;


-- ============================================================
-- 10. VERIFY DIRECT LEDGER WRITE RESTRICTIONS
-- ============================================================

DO $$
BEGIN

    IF pg_catalog.has_table_privilege(
        'service_role',
        'public.reward_points_ledger',
        'INSERT'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: service_role retains direct reward ledger INSERT permission.';

    END IF;


    IF pg_catalog.has_table_privilege(
        'service_role',
        'public.reward_points_ledger',
        'UPDATE'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: service_role retains direct reward ledger UPDATE permission.';

    END IF;


    IF pg_catalog.has_table_privilege(
        'service_role',
        'public.reward_points_ledger',
        'DELETE'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: service_role retains direct reward ledger DELETE permission.';

    END IF;


    IF pg_catalog.has_table_privilege(
        'service_role',
        'public.reward_accounts',
        'UPDATE'
    ) THEN

        RAISE EXCEPTION
            'Security verification failed: service_role has unexpected full UPDATE permission on reward accounts.';

    END IF;


    IF NOT pg_catalog.has_column_privilege(
        'service_role',
        'public.reward_accounts',
        'account_status',
        'UPDATE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: service_role cannot update reward account status.';

    END IF;


    RAISE NOTICE
        'Direct reward ledger and balance modification restrictions verified.';

END;
$$;


-- ============================================================
-- 11. DOCUMENT CORRECTED FINANCIAL CONTROLS
-- ============================================================

COMMENT ON FUNCTION public.post_credit_ledger_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, TEXT, TEXT, JSONB, UUID
) IS
'Trusted backend-only atomic Rewario Credit posting function. Enforces valid transaction directions, account locking, balance limits, reference-aware idempotency and immutable ledger posting.';


COMMENT ON FUNCTION public.post_reward_points_entry(
    UUID, TEXT, TEXT, BIGINT, TEXT,
    TEXT, UUID, TEXT, TIMESTAMPTZ, JSONB
) IS
'Trusted backend-only atomic reward points posting function. Enforces valid transaction directions, per-user locking, idempotency, balance overflow protection and lifetime counter protection.';


COMMENT ON TABLE public.reward_points_ledger IS
'Authoritative append-only reward points ledger. Direct service_role writes are prohibited. New reward movements must use the controlled posting function.';


COMMENT ON TABLE public.reward_accounts IS
'Customer reward account. Balance and lifetime counters are modified only through the controlled reward posting function.';


-- ============================================================
-- 12. COMPLETION NOTICE
-- ============================================================

DO $$
BEGIN

    RAISE NOTICE
        'REWARIO MIGRATION 025 COMPLETED SUCCESSFULLY.';

    RAISE NOTICE
        'Credit ledger transaction direction controls strengthened.';

    RAISE NOTICE
        'Reward ledger transaction direction controls strengthened.';

    RAISE NOTICE
        'Credit and reward idempotency checks strengthened.';

    RAISE NOTICE
        'Reward balance and lifetime counter overflow protection enabled.';

    RAISE NOTICE
        'Direct service_role reward ledger writes restricted.';

    RAISE NOTICE
        'Direct reward account balance updates restricted.';

END;
$$;


-- ============================================================
-- END OF MIGRATION 025
-- ============================================================

