
-- ============================================================
-- REWARIO
-- STAGE 9.8.17
-- REWARDS, REFERRALS AND CUSTOMER LOYALTY DATABASE
-- File: 017_rewards_and_referrals.sql
-- ============================================================

-- ============================================================
-- 1. CUSTOMER REWARD ACCOUNTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL UNIQUE
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    points_balance BIGINT NOT NULL DEFAULT 0
        CHECK (points_balance >= 0),

    lifetime_points_earned BIGINT NOT NULL DEFAULT 0
        CHECK (lifetime_points_earned >= 0),

    lifetime_points_redeemed BIGINT NOT NULL DEFAULT 0
        CHECK (lifetime_points_redeemed >= 0),

    account_status TEXT NOT NULL DEFAULT 'active'
        CHECK (account_status IN (
            'active',
            'restricted',
            'suspended',
            'closed'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reward_accounts_status
ON public.reward_accounts(account_status);


-- ============================================================
-- 2. REWARD POINTS LEDGER
-- Every points movement must be recorded here.
-- This is separate from money and gift-value ledgers.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_points_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    reward_account_id UUID NOT NULL
        REFERENCES public.reward_accounts(id) ON DELETE RESTRICT,

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    entry_type TEXT NOT NULL
        CHECK (entry_type IN (
            'purchase_earning',
            'gift_earning',
            'referral_reward',
            'campaign_bonus',
            'activity_reward',
            'redemption',
            'manual_adjustment',
            'reversal',
            'expiration'
        )),

    direction TEXT NOT NULL
        CHECK (direction IN ('credit', 'debit')),

    points BIGINT NOT NULL
        CHECK (points > 0),

    balance_after BIGINT NOT NULL
        CHECK (balance_after >= 0),

    source_type TEXT,
    source_id UUID,

    idempotency_key TEXT NOT NULL,

    description TEXT,

    -- NULL means these points do not expire.
    expires_at TIMESTAMPTZ,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT reward_ledger_account_idempotency_unique
        UNIQUE (reward_account_id, idempotency_key),

    CONSTRAINT reward_ledger_account_user_consistency
        UNIQUE (id, reward_account_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reward_ledger_user_created
ON public.reward_points_ledger(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reward_ledger_account_created
ON public.reward_points_ledger(reward_account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reward_ledger_source
ON public.reward_points_ledger(source_type, source_id);

CREATE INDEX IF NOT EXISTS idx_reward_ledger_expiry
ON public.reward_points_ledger(expires_at)
WHERE expires_at IS NOT NULL;


-- ============================================================
-- 3. REWARD EARNING RULES
-- Defines which approved activities earn points.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_earning_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    rule_code TEXT NOT NULL UNIQUE,

    rule_name TEXT NOT NULL,

    description TEXT,

    activity_type TEXT NOT NULL
        CHECK (activity_type IN (
            'purchase',
            'digital_gift',
            'physical_surprise',
            'gift_circle',
            'referral',
            'account_activity',
            'campaign',
            'other'
        )),

    points_calculation_type TEXT NOT NULL DEFAULT 'fixed'
        CHECK (points_calculation_type IN (
            'fixed',
            'per_unit',
            'percentage',
            'tiered',
            'manual'
        )),

    points_value BIGINT NOT NULL DEFAULT 0
        CHECK (points_value >= 0),

    minimum_qualifying_amount_minor BIGINT
        CHECK (
            minimum_qualifying_amount_minor IS NULL
            OR minimum_qualifying_amount_minor >= 0
        ),

    maximum_points_per_event BIGINT
        CHECK (
            maximum_points_per_event IS NULL
            OR maximum_points_per_event >= 0
        ),

    maximum_points_per_user BIGINT
        CHECK (
            maximum_points_per_user IS NULL
            OR maximum_points_per_user >= 0
        ),

    currency_code CHAR(3),

    -- NULL means no expiry is applied by this rule.
    points_expiry_days INTEGER
        CHECK (
            points_expiry_days IS NULL
            OR points_expiry_days > 0
        ),

    requires_payment_confirmation BOOLEAN NOT NULL DEFAULT FALSE,

    requires_admin_approval BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,

    configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT reward_rule_date_range_valid
        CHECK (
            ends_at IS NULL
            OR starts_at IS NULL
            OR ends_at > starts_at
        )
);

CREATE INDEX IF NOT EXISTS idx_reward_rules_activity
ON public.reward_earning_rules(activity_type, is_active);


-- ============================================================
-- 4. REWARD CAMPAIGNS
-- Supports time-limited loyalty campaigns and bonus points.
-- Does not implement random prize draws.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_code TEXT NOT NULL UNIQUE,

    campaign_name TEXT NOT NULL,

    description TEXT,

    campaign_type TEXT NOT NULL
        CHECK (campaign_type IN (
            'bonus_points',
            'multiplier',
            'referral_bonus',
            'activity_bonus',
            'loyalty_milestone',
            'other'
        )),

    bonus_points BIGINT NOT NULL DEFAULT 0
        CHECK (bonus_points >= 0),

    multiplier NUMERIC(10, 4)
        CHECK (multiplier IS NULL OR multiplier > 0),

    maximum_points_per_user BIGINT
        CHECK (
            maximum_points_per_user IS NULL
            OR maximum_points_per_user >= 0
        ),

    total_points_budget BIGINT
        CHECK (
            total_points_budget IS NULL
            OR total_points_budget >= 0
        ),

    points_expiry_days INTEGER
        CHECK (
            points_expiry_days IS NULL
            OR points_expiry_days > 0
        ),

    eligibility_rules JSONB NOT NULL DEFAULT '{}'::JSONB,

    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ,

    campaign_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (campaign_status IN (
            'draft',
            'scheduled',
            'active',
            'paused',
            'completed',
            'cancelled'
        )),

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT reward_campaign_date_range_valid
        CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_reward_campaigns_status_dates
ON public.reward_campaigns(campaign_status, starts_at, ends_at);


CREATE TABLE IF NOT EXISTS public.reward_campaign_participation (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_id UUID NOT NULL
        REFERENCES public.reward_campaigns(id) ON DELETE RESTRICT,

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    points_awarded BIGINT NOT NULL DEFAULT 0
        CHECK (points_awarded >= 0),

    participation_status TEXT NOT NULL DEFAULT 'registered'
        CHECK (participation_status IN (
            'registered',
            'qualified',
            'rewarded',
            'rejected',
            'withdrawn'
        )),

    qualification_data JSONB NOT NULL DEFAULT '{}'::JSONB,

    qualified_at TIMESTAMPTZ,
    rewarded_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (campaign_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reward_campaign_participation_user
ON public.reward_campaign_participation(user_id, created_at DESC);


-- ============================================================
-- 5. REWARD REDEMPTION CATALOGUE
-- Items customers may redeem with loyalty points.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_catalogue_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    item_code TEXT NOT NULL UNIQUE,

    item_name TEXT NOT NULL,

    description TEXT,

    item_type TEXT NOT NULL
        CHECK (item_type IN (
            'voucher',
            'airtime',
            'data',
            'marketplace_item',
            'service',
            'discount',
            'other'
        )),

    points_cost BIGINT NOT NULL
        CHECK (points_cost > 0),

    monetary_value_minor BIGINT
        CHECK (
            monetary_value_minor IS NULL
            OR monetary_value_minor >= 0
        ),

    currency_code CHAR(3),

    available_quantity BIGINT
        CHECK (
            available_quantity IS NULL
            OR available_quantity >= 0
        ),

    per_user_limit INTEGER
        CHECK (per_user_limit IS NULL OR per_user_limit > 0),

    country_code CHAR(2),

    item_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    item_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (item_status IN (
            'draft',
            'active',
            'paused',
            'out_of_stock',
            'retired'
        )),

    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT reward_catalogue_date_range_valid
        CHECK (
            ends_at IS NULL
            OR starts_at IS NULL
            OR ends_at > starts_at
        )
);

CREATE INDEX IF NOT EXISTS idx_reward_catalogue_status
ON public.reward_catalogue_items(item_status, item_type);


-- ============================================================
-- 6. CUSTOMER REWARD REDEMPTIONS
-- A redemption is not complete until fulfilment is confirmed.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_redemptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    redemption_reference TEXT NOT NULL UNIQUE,

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    reward_account_id UUID NOT NULL
        REFERENCES public.reward_accounts(id) ON DELETE RESTRICT,

    catalogue_item_id UUID NOT NULL
        REFERENCES public.reward_catalogue_items(id) ON DELETE RESTRICT,

    points_cost BIGINT NOT NULL
        CHECK (points_cost > 0),

    redemption_status TEXT NOT NULL DEFAULT 'requested'
        CHECK (redemption_status IN (
            'requested',
            'points_reserved',
            'approved',
            'processing',
            'fulfilled',
            'rejected',
            'cancelled',
            'failed',
            'reversed'
        )),

    fulfilment_reference TEXT,

    fulfilment_details JSONB NOT NULL DEFAULT '{}'::JSONB,

    failure_reason TEXT,

    idempotency_key TEXT NOT NULL,

    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at TIMESTAMPTZ,
    fulfilled_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_reward_redemptions_user
ON public.reward_redemptions(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reward_redemptions_status
ON public.reward_redemptions(redemption_status, created_at);


-- ============================================================
-- 7. CUSTOMER REFERRAL CODES
-- Each customer can have a unique referral code.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_referral_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL UNIQUE
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    referral_code TEXT NOT NULL UNIQUE,

    code_status TEXT NOT NULL DEFAULT 'active'
        CHECK (code_status IN (
            'active',
            'paused',
            'revoked'
        )),

    total_referrals INTEGER NOT NULL DEFAULT 0
        CHECK (total_referrals >= 0),

    successful_referrals INTEGER NOT NULL DEFAULT 0
        CHECK (successful_referrals >= 0),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reward_referral_codes_status
ON public.reward_referral_codes(code_status);


-- ============================================================
-- 8. REFERRAL RELATIONSHIPS
-- One referred account can only have one originating referrer.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_referrals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    referral_code_id UUID NOT NULL
        REFERENCES public.reward_referral_codes(id) ON DELETE RESTRICT,

    referrer_user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    referred_user_id UUID NOT NULL UNIQUE
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    referral_status TEXT NOT NULL DEFAULT 'registered'
        CHECK (referral_status IN (
            'registered',
            'pending_qualification',
            'qualified',
            'reward_pending',
            'rewarded',
            'rejected',
            'cancelled'
        )),

    qualification_type TEXT,

    qualification_reference TEXT,

    qualification_data JSONB NOT NULL DEFAULT '{}'::JSONB,

    fraud_status TEXT NOT NULL DEFAULT 'not_reviewed'
        CHECK (fraud_status IN (
            'not_reviewed',
            'under_review',
            'cleared',
            'flagged',
            'rejected'
        )),

    referred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    qualified_at TIMESTAMPTZ,
    rewarded_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT reward_referral_no_self_referral
        CHECK (referrer_user_id <> referred_user_id)
);

CREATE INDEX IF NOT EXISTS idx_reward_referrals_referrer
ON public.reward_referrals(referrer_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reward_referrals_status
ON public.reward_referrals(referral_status, fraud_status);


-- ============================================================
-- 9. REFERRAL REWARD RECORDS
-- Keeps inviter and referred-user rewards separately traceable.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_referral_rewards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    referral_id UUID NOT NULL
        REFERENCES public.reward_referrals(id) ON DELETE RESTRICT,

    beneficiary_user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    beneficiary_role TEXT NOT NULL
        CHECK (beneficiary_role IN (
            'referrer',
            'referred_user'
        )),

    points_awarded BIGINT NOT NULL
        CHECK (points_awarded > 0),

    reward_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (reward_status IN (
            'pending',
            'approved',
            'awarded',
            'rejected',
            'reversed'
        )),

    ledger_entry_id UUID
        REFERENCES public.reward_points_ledger(id) ON DELETE RESTRICT,

    approval_reference TEXT,

    approved_at TIMESTAMPTZ,
    awarded_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (referral_id, beneficiary_role)
);

CREATE INDEX IF NOT EXISTS idx_reward_referral_rewards_beneficiary
ON public.reward_referral_rewards(beneficiary_user_id, reward_status);


-- ============================================================
-- 10. REFERRAL EVENTS
-- Records referral milestones and important changes.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_referral_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    referral_id UUID NOT NULL
        REFERENCES public.reward_referrals(id) ON DELETE RESTRICT,

    event_type TEXT NOT NULL
        CHECK (event_type IN (
            'referral_registered',
            'account_verified',
            'first_qualifying_activity',
            'qualification_met',
            'fraud_review_started',
            'fraud_review_cleared',
            'fraud_flagged',
            'reward_approved',
            'reward_awarded',
            'reward_rejected',
            'referral_cancelled',
            'other'
        )),

    event_description TEXT,

    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    event_data JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reward_referral_events_referral
ON public.reward_referral_events(referral_id, created_at);


-- ============================================================
-- 11. REFERRAL FRAUD AND ELIGIBILITY REVIEWS
-- Supports manual and automated anti-abuse checks.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.reward_referral_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    referral_id UUID NOT NULL
        REFERENCES public.reward_referrals(id) ON DELETE RESTRICT,

    review_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (review_status IN (
            'pending',
            'in_progress',
            'cleared',
            'flagged',
            'rejected'
        )),

    review_reason TEXT,

    risk_score NUMERIC(6, 2)
        CHECK (
            risk_score IS NULL
            OR risk_score BETWEEN 0 AND 100
        ),

    risk_indicators JSONB NOT NULL DEFAULT '{}'::JSONB,

    reviewer_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    review_notes TEXT,

    reviewed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reward_referral_reviews_status
ON public.reward_referral_reviews(review_status, created_at DESC);


-- ============================================================
-- 12. ATOMIC REWARD POINTS POSTING FUNCTION
--
-- This function:
-- - Creates the account when needed.
-- - Locks the account before changing its balance.
-- - Prevents duplicate posting through idempotency.
-- - Prevents negative balances.
-- - Updates the ledger and account in one transaction.
--
-- Only trusted backend operations should call this function.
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
AS $$
DECLARE
    v_account public.reward_accounts%ROWTYPE;
    v_existing public.reward_points_ledger%ROWTYPE;
    v_entry_id UUID;
    v_new_balance BIGINT;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'User ID is required';
    END IF;

    IF p_points IS NULL OR p_points <= 0 THEN
        RAISE EXCEPTION 'Points must be greater than zero';
    END IF;

    IF p_idempotency_key IS NULL
       OR LENGTH(BTRIM(p_idempotency_key)) = 0 THEN
        RAISE EXCEPTION 'Idempotency key is required';
    END IF;

    IF p_entry_type NOT IN (
        'purchase_earning',
        'gift_earning',
        'referral_reward',
        'campaign_bonus',
        'activity_reward',
        'redemption',
        'manual_adjustment',
        'reversal',
        'expiration'
    ) THEN
        RAISE EXCEPTION 'Invalid reward entry type';
    END IF;

    IF p_direction NOT IN ('credit', 'debit') THEN
        RAISE EXCEPTION 'Invalid reward entry direction';
    END IF;

    IF p_metadata IS NULL THEN
        p_metadata := '{}'::JSONB;
    END IF;

    -- Serialise postings for this user to prevent balance races.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            p_user_id::TEXT || ':reward_points',
            0
        )
    );

    INSERT INTO public.reward_accounts (user_id)
    VALUES (p_user_id)
    ON CONFLICT (user_id) DO NOTHING;

    SELECT *
    INTO v_account
    FROM public.reward_accounts
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reward account could not be created';
    END IF;

    IF v_account.account_status <> 'active' THEN
        RAISE EXCEPTION 'Reward account is not active';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.reward_points_ledger
    WHERE reward_account_id = v_account.id
      AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing.entry_type = p_entry_type
           AND v_existing.direction = p_direction
           AND v_existing.points = p_points
           AND v_existing.source_type IS NOT DISTINCT FROM p_source_type
           AND v_existing.source_id IS NOT DISTINCT FROM p_source_id
        THEN
            RETURN v_existing.id;
        ELSE
            RAISE EXCEPTION
                'Idempotency key has already been used with different data';
        END IF;
    END IF;

    IF p_direction = 'credit' THEN
        v_new_balance := v_account.points_balance + p_points;
    ELSE
        IF v_account.points_balance < p_points THEN
            RAISE EXCEPTION 'Insufficient reward points';
        END IF;

        v_new_balance := v_account.points_balance - p_points;
    END IF;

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

        updated_at = NOW()
    WHERE id = v_account.id;

    RETURN v_entry_id;
END;
$$;


-- ============================================================
-- 13. UPDATED-AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS set_reward_accounts_updated_at
ON public.reward_accounts;

CREATE TRIGGER set_reward_accounts_updated_at
BEFORE UPDATE ON public.reward_accounts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_rules_updated_at
ON public.reward_earning_rules;

CREATE TRIGGER set_reward_rules_updated_at
BEFORE UPDATE ON public.reward_earning_rules
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_campaigns_updated_at
ON public.reward_campaigns;

CREATE TRIGGER set_reward_campaigns_updated_at
BEFORE UPDATE ON public.reward_campaigns
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_campaign_participation_updated_at
ON public.reward_campaign_participation;

CREATE TRIGGER set_reward_campaign_participation_updated_at
BEFORE UPDATE ON public.reward_campaign_participation
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_catalogue_items_updated_at
ON public.reward_catalogue_items;

CREATE TRIGGER set_reward_catalogue_items_updated_at
BEFORE UPDATE ON public.reward_catalogue_items
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_redemptions_updated_at
ON public.reward_redemptions;

CREATE TRIGGER set_reward_redemptions_updated_at
BEFORE UPDATE ON public.reward_redemptions
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_referral_codes_updated_at
ON public.reward_referral_codes;

CREATE TRIGGER set_reward_referral_codes_updated_at
BEFORE UPDATE ON public.reward_referral_codes
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_referrals_updated_at
ON public.reward_referrals;

CREATE TRIGGER set_reward_referrals_updated_at
BEFORE UPDATE ON public.reward_referrals
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_referral_rewards_updated_at
ON public.reward_referral_rewards;

CREATE TRIGGER set_reward_referral_rewards_updated_at
BEFORE UPDATE ON public.reward_referral_rewards
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_reward_referral_reviews_updated_at
ON public.reward_referral_reviews;

CREATE TRIGGER set_reward_referral_reviews_updated_at
BEFORE UPDATE ON public.reward_referral_reviews
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 14. ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.reward_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_points_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_earning_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_campaign_participation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_catalogue_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_referral_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_referral_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_referral_reviews ENABLE ROW LEVEL SECURITY;


-- Customers can read their own reward account.

DROP POLICY IF EXISTS reward_accounts_select_own
ON public.reward_accounts;

CREATE POLICY reward_accounts_select_own
ON public.reward_accounts
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Customers can read their own points history.

DROP POLICY IF EXISTS reward_ledger_select_own
ON public.reward_points_ledger;

CREATE POLICY reward_ledger_select_own
ON public.reward_points_ledger
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Customers can read active earning rules.

DROP POLICY IF EXISTS reward_rules_select_active
ON public.reward_earning_rules;

CREATE POLICY reward_rules_select_active
ON public.reward_earning_rules
FOR SELECT
TO authenticated
USING (is_active = TRUE);


-- Customers can read active campaigns.

DROP POLICY IF EXISTS reward_campaigns_select_active
ON public.reward_campaigns;

CREATE POLICY reward_campaigns_select_active
ON public.reward_campaigns
FOR SELECT
TO authenticated
USING (
    campaign_status IN ('scheduled', 'active')
);


-- Customers can read their own campaign participation.

DROP POLICY IF EXISTS reward_campaign_participation_select_own
ON public.reward_campaign_participation;

CREATE POLICY reward_campaign_participation_select_own
ON public.reward_campaign_participation
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Customers can read active reward catalogue items.

DROP POLICY IF EXISTS reward_catalogue_select_active
ON public.reward_catalogue_items;

CREATE POLICY reward_catalogue_select_active
ON public.reward_catalogue_items
FOR SELECT
TO authenticated
USING (item_status = 'active');


-- Customers can read their own redemptions.

DROP POLICY IF EXISTS reward_redemptions_select_own
ON public.reward_redemptions;

CREATE POLICY reward_redemptions_select_own
ON public.reward_redemptions
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Customers can read their own referral code.

DROP POLICY IF EXISTS reward_referral_codes_select_own
ON public.reward_referral_codes;

CREATE POLICY reward_referral_codes_select_own
ON public.reward_referral_codes
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- Referrers and referred users can read their referral relationship.

DROP POLICY IF EXISTS reward_referrals_select_involved
ON public.reward_referrals;

CREATE POLICY reward_referrals_select_involved
ON public.reward_referrals
FOR SELECT
TO authenticated
USING (
    referrer_user_id = (SELECT auth.uid())
    OR referred_user_id = (SELECT auth.uid())
);


-- A beneficiary can read their own referral reward record.

DROP POLICY IF EXISTS reward_referral_rewards_select_own
ON public.reward_referral_rewards;

CREATE POLICY reward_referral_rewards_select_own
ON public.reward_referral_rewards
FOR SELECT
TO authenticated
USING (beneficiary_user_id = (SELECT auth.uid()));


-- Referral events are visible only to the two users involved.

DROP POLICY IF EXISTS reward_referral_events_select_involved
ON public.reward_referral_events;

CREATE POLICY reward_referral_events_select_involved
ON public.reward_referral_events
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.reward_referrals r
        WHERE r.id = referral_id
          AND (
              r.referrer_user_id = (SELECT auth.uid())
              OR r.referred_user_id = (SELECT auth.uid())
          )
    )
);


-- Referral review records are internal and have no customer policy.
-- Customers cannot read internal fraud indicators or reviewer notes.


-- ============================================================
-- 15. PRIVILEGES
-- ============================================================

REVOKE ALL ON TABLE public.reward_accounts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_points_ledger
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_earning_rules
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_campaigns
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_campaign_participation
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_catalogue_items
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_redemptions
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_referral_codes
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_referrals
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_referral_rewards
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_referral_events
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.reward_referral_reviews
FROM PUBLIC, anon, authenticated;


-- SELECT privileges are limited to tables with customer-facing
-- SELECT policies above. RLS still determines which rows are visible.

GRANT SELECT ON TABLE
    public.reward_accounts,
    public.reward_points_ledger,
    public.reward_earning_rules,
    public.reward_campaigns,
    public.reward_campaign_participation,
    public.reward_catalogue_items,
    public.reward_redemptions,
    public.reward_referral_codes,
    public.reward_referrals,
    public.reward_referral_rewards,
    public.reward_referral_events
TO authenticated;


-- Backend service role manages all reward and referral records.

GRANT ALL ON TABLE
    public.reward_accounts,
    public.reward_points_ledger,
    public.reward_earning_rules,
    public.reward_campaigns,
    public.reward_campaign_participation,
    public.reward_catalogue_items,
    public.reward_redemptions,
    public.reward_referral_codes,
    public.reward_referrals,
    public.reward_referral_rewards,
    public.reward_referral_events,
    public.reward_referral_reviews
TO service_role;


-- Only trusted backend code may post points.

REVOKE ALL ON FUNCTION public.post_reward_points_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    TIMESTAMPTZ,
    JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.post_reward_points_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    TIMESTAMPTZ,
    JSONB
) TO service_role;


-- ============================================================
-- 16. SECURITY AND DESIGN COMMENTS
-- ============================================================

COMMENT ON TABLE public.reward_accounts IS
'Customer loyalty points accounts. Separate from monetary wallets and gift balances.';

COMMENT ON TABLE public.reward_points_ledger IS
'Authoritative history of all loyalty point credits and debits. Do not directly edit or delete ledger entries.';

COMMENT ON TABLE public.reward_earning_rules IS
'Configurable rules for earning loyalty points through approved Rewario activities.';

COMMENT ON TABLE public.reward_campaigns IS
'Configured loyalty campaigns and bonus point programmes. Random prize draws are not implemented here.';

COMMENT ON TABLE public.reward_catalogue_items IS
'Approved catalogue of items and services customers may redeem with loyalty points.';

COMMENT ON TABLE public.reward_referrals IS
'Referral relationships with qualification and fraud-screening status.';

COMMENT ON TABLE public.reward_referral_reviews IS
'Internal referral fraud and eligibility review records. Not customer-readable.';

COMMENT ON FUNCTION public.post_reward_points_entry(
    UUID,
    TEXT,
    TEXT,
    BIGINT,
    TEXT,
    TEXT,
    UUID,
    TEXT,
    TIMESTAMPTZ,
    JSONB
) IS
'Atomic, idempotent reward points posting. Available to service_role only.';

