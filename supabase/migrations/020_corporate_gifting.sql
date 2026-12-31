
-- ============================================================
-- REWARIO
-- STAGE 9.8.20
-- CORPORATE GIFTING AND BUSINESS ACCOUNT DATABASE
-- Migration: 020_corporate_gifting.sql
-- ============================================================


-- ------------------------------------------------------------
-- 1. CORPORATE ACCOUNTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    account_reference TEXT NOT NULL UNIQUE,

    legal_business_name TEXT NOT NULL,

    trading_name TEXT,

    business_registration_number TEXT,

    business_type TEXT NOT NULL DEFAULT 'company'
        CHECK (
            business_type IN (
                'company',
                'enterprise',
                'nonprofit',
                'government',
                'educational',
                'association',
                'other'
            )
        ),

    industry TEXT,

    country_code CHAR(2) NOT NULL,

    state_code TEXT,

    city_code TEXT,

    business_address TEXT,

    business_email TEXT,

    business_phone TEXT,

    website_url TEXT,

    owner_user_id UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    account_status TEXT NOT NULL DEFAULT 'pending_verification'
        CHECK (
            account_status IN (
                'pending_verification',
                'active',
                'suspended',
                'restricted',
                'closed'
            )
        ),

    verification_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            verification_status IN (
                'pending',
                'under_review',
                'verified',
                'rejected',
                'expired'
            )
        ),

    verified_at TIMESTAMPTZ,

    verified_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    default_currency_code CHAR(3) NOT NULL DEFAULT 'NGN',

    account_settings JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_accounts_owner
ON public.corporate_accounts (owner_user_id);

CREATE INDEX IF NOT EXISTS idx_corporate_accounts_country
ON public.corporate_accounts (
    country_code,
    account_status
);

CREATE INDEX IF NOT EXISTS idx_corporate_accounts_verification
ON public.corporate_accounts (
    verification_status,
    account_status
);


-- ------------------------------------------------------------
-- 2. CORPORATE ACCOUNT MEMBERS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    user_id UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    member_role TEXT NOT NULL DEFAULT 'member'
        CHECK (
            member_role IN (
                'owner',
                'business_admin',
                'finance_manager',
                'campaign_manager',
                'approver',
                'department_manager',
                'member',
                'viewer'
            )
        ),

    member_status TEXT NOT NULL DEFAULT 'invited'
        CHECK (
            member_status IN (
                'invited',
                'active',
                'suspended',
                'removed'
            )
        ),

    permission_overrides JSONB NOT NULL DEFAULT '{}'::JSONB,

    invited_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    invited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    accepted_at TIMESTAMPTZ,

    last_active_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_member_unique
    UNIQUE (corporate_account_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_corporate_members_user
ON public.corporate_members (
    user_id,
    member_status
);

CREATE INDEX IF NOT EXISTS idx_corporate_members_account
ON public.corporate_members (
    corporate_account_id,
    member_role,
    member_status
);


-- ------------------------------------------------------------
-- 3. CORPORATE DEPARTMENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_departments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    department_name TEXT NOT NULL,

    department_code TEXT,

    description TEXT,

    department_head_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    parent_department_id UUID
        REFERENCES public.corporate_departments(id)
        ON DELETE SET NULL,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_department_name_unique
    UNIQUE (
        corporate_account_id,
        department_name
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_departments_account
ON public.corporate_departments (
    corporate_account_id,
    is_active
);


-- ------------------------------------------------------------
-- 4. CORPORATE BILLING PROFILES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_billing_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    billing_name TEXT NOT NULL,

    billing_email TEXT NOT NULL,

    billing_phone TEXT,

    billing_address TEXT,

    country_code CHAR(2) NOT NULL,

    tax_identification_number TEXT,

    currency_code CHAR(3) NOT NULL,

    is_default BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    billing_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_billing_profiles_account
ON public.corporate_billing_profiles (
    corporate_account_id,
    is_active
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_corporate_billing_default
ON public.corporate_billing_profiles (
    corporate_account_id
)
WHERE is_default = TRUE;


-- ------------------------------------------------------------
-- 5. CORPORATE BRAND PROFILES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_brand_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    brand_name TEXT NOT NULL,

    logo_storage_bucket TEXT,

    logo_storage_path TEXT,

    primary_color TEXT,

    secondary_color TEXT,

    accent_color TEXT,

    approved_sender_name TEXT,

    approved_signature TEXT,

    brand_guidelines JSONB NOT NULL DEFAULT '{}'::JSONB,

    is_default BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    approved_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    approved_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_brand_profiles_account
ON public.corporate_brand_profiles (
    corporate_account_id,
    is_active
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_corporate_brand_default
ON public.corporate_brand_profiles (
    corporate_account_id
)
WHERE is_default = TRUE;


-- ------------------------------------------------------------
-- 6. CORPORATE GIFTING CAMPAIGNS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_gifting_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    campaign_reference TEXT NOT NULL UNIQUE,

    campaign_name TEXT NOT NULL,

    campaign_description TEXT,

    campaign_type TEXT NOT NULL
        CHECK (
            campaign_type IN (
                'employee_appreciation',
                'customer_appreciation',
                'festive_gifting',
                'birthday',
                'anniversary',
                'wedding',
                'graduation',
                'employee_reward',
                'customer_reward',
                'business_event',
                'bulk_gifting',
                'custom'
            )
        ),

    gifting_service TEXT NOT NULL DEFAULT 'mixed'
        CHECK (
            gifting_service IN (
                'digital_gifts',
                'physical_surprises',
                'mixed'
            )
        ),

    department_id UUID
        REFERENCES public.corporate_departments(id)
        ON DELETE SET NULL,

    brand_profile_id UUID
        REFERENCES public.corporate_brand_profiles(id)
        ON DELETE SET NULL,

    billing_profile_id UUID
        REFERENCES public.corporate_billing_profiles(id)
        ON DELETE SET NULL,

    currency_code CHAR(3) NOT NULL,

    planned_recipient_count INTEGER NOT NULL DEFAULT 0
        CHECK (planned_recipient_count >= 0),

    campaign_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            campaign_status IN (
                'draft',
                'pending_approval',
                'approved',
                'rejected',
                'budget_reserved',
                'payment_pending',
                'ready',
                'processing',
                'completed',
                'partially_completed',
                'cancelled',
                'failed'
            )
        ),

    scheduled_at TIMESTAMPTZ,

    starts_at TIMESTAMPTZ,

    ends_at TIMESTAMPTZ,

    created_by UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    submitted_at TIMESTAMPTZ,

    approved_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ,

    campaign_settings JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_campaign_dates_check
    CHECK (
        ends_at IS NULL
        OR starts_at IS NULL
        OR ends_at > starts_at
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaigns_account
ON public.corporate_gifting_campaigns (
    corporate_account_id,
    campaign_status,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaigns_schedule
ON public.corporate_gifting_campaigns (
    scheduled_at,
    campaign_status
);


-- ------------------------------------------------------------
-- 7. CORPORATE CAMPAIGN APPROVALS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_campaign_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_id UUID NOT NULL
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE RESTRICT,

    approver_user_id UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    approval_stage INTEGER NOT NULL DEFAULT 1
        CHECK (approval_stage >= 1),

    approval_role TEXT,

    approval_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            approval_status IN (
                'pending',
                'approved',
                'rejected',
                'withdrawn',
                'skipped'
            )
        ),

    approval_comment TEXT,

    decided_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_campaign_approval_stage_unique
    UNIQUE (
        campaign_id,
        approver_user_id,
        approval_stage
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaign_approvals
ON public.corporate_campaign_approvals (
    campaign_id,
    approval_stage,
    approval_status
);


-- ------------------------------------------------------------
-- 8. CORPORATE CAMPAIGN BUDGETS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_campaign_budgets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_id UUID NOT NULL UNIQUE
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE RESTRICT,

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL,

    allocated_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (allocated_amount_minor >= 0),

    reserved_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (reserved_amount_minor >= 0),

    spent_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (spent_amount_minor >= 0),

    released_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (released_amount_minor >= 0),

    budget_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            budget_status IN (
                'draft',
                'pending_approval',
                'approved',
                'active',
                'exhausted',
                'closed',
                'cancelled'
            )
        ),

    approved_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    approved_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_budget_reserved_check
    CHECK (
        reserved_amount_minor <= allocated_amount_minor
    ),

    CONSTRAINT corporate_budget_spent_check
    CHECK (
        spent_amount_minor <= allocated_amount_minor
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaign_budgets_account
ON public.corporate_campaign_budgets (
    corporate_account_id,
    budget_status
);


-- ------------------------------------------------------------
-- 9. CORPORATE BUDGET LEDGER
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_budget_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    campaign_budget_id UUID NOT NULL
        REFERENCES public.corporate_campaign_budgets(id)
        ON DELETE RESTRICT,

    campaign_id UUID NOT NULL
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE RESTRICT,

    entry_type TEXT NOT NULL
        CHECK (
            entry_type IN (
                'allocation',
                'reservation',
                'spending',
                'release',
                'refund',
                'adjustment',
                'reversal'
            )
        ),

    direction TEXT NOT NULL
        CHECK (direction IN ('credit', 'debit')),

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    currency_code CHAR(3) NOT NULL,

    reference_type TEXT,

    reference_id UUID,

    idempotency_key TEXT NOT NULL UNIQUE,

    description TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_budget_ledger_campaign
ON public.corporate_budget_ledger (
    campaign_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_corporate_budget_ledger_account
ON public.corporate_budget_ledger (
    corporate_account_id,
    created_at DESC
);


-- ------------------------------------------------------------
-- 10. CORPORATE RECIPIENT LISTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_recipient_lists (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    list_name TEXT NOT NULL,

    description TEXT,

    recipient_category TEXT NOT NULL DEFAULT 'general'
        CHECK (
            recipient_category IN (
                'employees',
                'customers',
                'partners',
                'suppliers',
                'guests',
                'general'
            )
        ),

    department_id UUID
        REFERENCES public.corporate_departments(id)
        ON DELETE SET NULL,

    recipient_count INTEGER NOT NULL DEFAULT 0
        CHECK (recipient_count >= 0),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_by UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_recipient_list_name_unique
    UNIQUE (
        corporate_account_id,
        list_name
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_recipient_lists_account
ON public.corporate_recipient_lists (
    corporate_account_id,
    is_active
);


-- ------------------------------------------------------------
-- 11. CORPORATE CAMPAIGN RECIPIENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_campaign_recipients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_id UUID NOT NULL
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE RESTRICT,

    recipient_list_id UUID
        REFERENCES public.corporate_recipient_lists(id)
        ON DELETE SET NULL,

    department_id UUID
        REFERENCES public.corporate_departments(id)
        ON DELETE SET NULL,

    external_recipient_reference TEXT,

    recipient_name TEXT NOT NULL,

    recipient_email TEXT,

    recipient_phone TEXT,

    recipient_whatsapp TEXT,

    recipient_country_code CHAR(2),

    recipient_state_code TEXT,

    recipient_city_code TEXT,

    preferred_language TEXT DEFAULT 'en',

    gift_type TEXT NOT NULL DEFAULT 'digital'
        CHECK (
            gift_type IN (
                'digital',
                'physical',
                'recipient_choice'
            )
        ),

    gift_value_minor BIGINT
        CHECK (
            gift_value_minor IS NULL
            OR gift_value_minor >= 0
        ),

    currency_code CHAR(3),

    personal_message TEXT,

    delivery_instructions TEXT,

    recipient_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            recipient_status IN (
                'pending',
                'validated',
                'approved',
                'processing',
                'sent',
                'delivered',
                'opened',
                'redeemed',
                'completed',
                'failed',
                'cancelled',
                'skipped'
            )
        ),

    validation_errors JSONB NOT NULL DEFAULT '[]'::JSONB,

    recipient_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaign_recipients_campaign
ON public.corporate_campaign_recipients (
    campaign_id,
    recipient_status
);

CREATE INDEX IF NOT EXISTS idx_corporate_campaign_recipients_list
ON public.corporate_campaign_recipients (
    recipient_list_id
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_corporate_campaign_recipient_external_reference
ON public.corporate_campaign_recipients (
    campaign_id,
    external_recipient_reference
)
WHERE external_recipient_reference IS NOT NULL;


-- ------------------------------------------------------------
-- 12. CORPORATE GIFT BATCHES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_gift_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    campaign_id UUID NOT NULL
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE RESTRICT,

    batch_reference TEXT NOT NULL UNIQUE,

    batch_type TEXT NOT NULL
        CHECK (
            batch_type IN (
                'digital',
                'physical',
                'mixed'
            )
        ),

    batch_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            batch_status IN (
                'draft',
                'pending_approval',
                'approved',
                'payment_pending',
                'ready',
                'processing',
                'completed',
                'partially_completed',
                'failed',
                'cancelled'
            )
        ),

    total_recipients INTEGER NOT NULL DEFAULT 0
        CHECK (total_recipients >= 0),

    successful_items INTEGER NOT NULL DEFAULT 0
        CHECK (successful_items >= 0),

    failed_items INTEGER NOT NULL DEFAULT 0
        CHECK (failed_items >= 0),

    total_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (total_amount_minor >= 0),

    currency_code CHAR(3) NOT NULL,

    payment_transaction_id UUID
        REFERENCES public.payment_transactions(id)
        ON DELETE SET NULL,

    created_by UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    scheduled_at TIMESTAMPTZ,

    processing_started_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ,

    batch_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_gift_batches_campaign
ON public.corporate_gift_batches (
    campaign_id,
    batch_status
);

CREATE INDEX IF NOT EXISTS idx_corporate_gift_batches_account
ON public.corporate_gift_batches (
    corporate_account_id,
    created_at DESC
);


-- ------------------------------------------------------------
-- 13. CORPORATE GIFT BATCH ITEMS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_gift_batch_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    batch_id UUID NOT NULL
        REFERENCES public.corporate_gift_batches(id)
        ON DELETE RESTRICT,

    campaign_recipient_id UUID NOT NULL
        REFERENCES public.corporate_campaign_recipients(id)
        ON DELETE RESTRICT,

    digital_gift_id UUID
        REFERENCES public.digital_gifts(id)
        ON DELETE SET NULL,

    surprise_order_id UUID
        REFERENCES public.surprise_orders(id)
        ON DELETE SET NULL,

    item_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            item_status IN (
                'pending',
                'validated',
                'payment_pending',
                'processing',
                'created',
                'sent',
                'delivered',
                'completed',
                'failed',
                'cancelled',
                'skipped'
            )
        ),

    gift_value_minor BIGINT
        CHECK (
            gift_value_minor IS NULL
            OR gift_value_minor >= 0
        ),

    service_fee_minor BIGINT NOT NULL DEFAULT 0
        CHECK (service_fee_minor >= 0),

    delivery_fee_minor BIGINT NOT NULL DEFAULT 0
        CHECK (delivery_fee_minor >= 0),

    total_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (total_amount_minor >= 0),

    currency_code CHAR(3) NOT NULL,

    failure_reason TEXT,

    processed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT corporate_batch_item_gift_reference_check
    CHECK (
        digital_gift_id IS NULL
        OR surprise_order_id IS NULL
    ),

    CONSTRAINT corporate_batch_recipient_unique
    UNIQUE (
        batch_id,
        campaign_recipient_id
    )
);

CREATE INDEX IF NOT EXISTS idx_corporate_gift_batch_items_batch
ON public.corporate_gift_batch_items (
    batch_id,
    item_status
);

CREATE INDEX IF NOT EXISTS idx_corporate_gift_batch_items_gift
ON public.corporate_gift_batch_items (
    digital_gift_id
);

CREATE INDEX IF NOT EXISTS idx_corporate_gift_batch_items_surprise
ON public.corporate_gift_batch_items (
    surprise_order_id
);


-- ------------------------------------------------------------
-- 14. CORPORATE RECIPIENT IMPORT JOBS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_recipient_import_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    recipient_list_id UUID
        REFERENCES public.corporate_recipient_lists(id)
        ON DELETE SET NULL,

    campaign_id UUID
        REFERENCES public.corporate_gifting_campaigns(id)
        ON DELETE SET NULL,

    uploaded_by UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    storage_bucket TEXT NOT NULL,

    storage_path TEXT NOT NULL,

    original_filename TEXT,

    file_format TEXT NOT NULL
        CHECK (
            file_format IN (
                'csv',
                'xlsx',
                'xls',
                'other'
            )
        ),

    import_status TEXT NOT NULL DEFAULT 'uploaded'
        CHECK (
            import_status IN (
                'uploaded',
                'queued',
                'processing',
                'completed',
                'completed_with_errors',
                'failed',
                'cancelled'
            )
        ),

    total_rows INTEGER NOT NULL DEFAULT 0
        CHECK (total_rows >= 0),

    valid_rows INTEGER NOT NULL DEFAULT 0
        CHECK (valid_rows >= 0),

    invalid_rows INTEGER NOT NULL DEFAULT 0
        CHECK (invalid_rows >= 0),

    imported_rows INTEGER NOT NULL DEFAULT 0
        CHECK (imported_rows >= 0),

    error_report JSONB NOT NULL DEFAULT '[]'::JSONB,

    column_mapping JSONB NOT NULL DEFAULT '{}'::JSONB,

    processing_started_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_import_jobs_account
ON public.corporate_recipient_import_jobs (
    corporate_account_id,
    import_status,
    created_at DESC
);


-- ------------------------------------------------------------
-- 15. CORPORATE ACCOUNT EVENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.corporate_account_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    corporate_account_id UUID NOT NULL
        REFERENCES public.corporate_accounts(id)
        ON DELETE RESTRICT,

    actor_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    event_type TEXT NOT NULL
        CHECK (
            event_type IN (
                'account_created',
                'account_updated',
                'account_verified',
                'account_suspended',
                'account_reactivated',
                'member_invited',
                'member_joined',
                'member_role_changed',
                'member_removed',
                'department_created',
                'billing_profile_changed',
                'brand_profile_changed',
                'campaign_created',
                'campaign_submitted',
                'campaign_approved',
                'campaign_rejected',
                'campaign_cancelled',
                'budget_allocated',
                'budget_reserved',
                'budget_spent',
                'budget_released',
                'recipient_imported',
                'gift_batch_created',
                'gift_batch_processed',
                'other'
            )
        ),

    entity_type TEXT,

    entity_id UUID,

    event_description TEXT,

    event_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_corporate_account_events_account
ON public.corporate_account_events (
    corporate_account_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_corporate_account_events_entity
ON public.corporate_account_events (
    entity_type,
    entity_id
);


-- ------------------------------------------------------------
-- 16. UPDATED_AT TRIGGERS
-- ------------------------------------------------------------

CREATE TRIGGER set_corporate_accounts_updated_at
BEFORE UPDATE ON public.corporate_accounts
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_members_updated_at
BEFORE UPDATE ON public.corporate_members
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_departments_updated_at
BEFORE UPDATE ON public.corporate_departments
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_billing_profiles_updated_at
BEFORE UPDATE ON public.corporate_billing_profiles
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_brand_profiles_updated_at
BEFORE UPDATE ON public.corporate_brand_profiles
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_gifting_campaigns_updated_at
BEFORE UPDATE ON public.corporate_gifting_campaigns
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_campaign_approvals_updated_at
BEFORE UPDATE ON public.corporate_campaign_approvals
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_campaign_budgets_updated_at
BEFORE UPDATE ON public.corporate_campaign_budgets
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_recipient_lists_updated_at
BEFORE UPDATE ON public.corporate_recipient_lists
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_campaign_recipients_updated_at
BEFORE UPDATE ON public.corporate_campaign_recipients
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_gift_batches_updated_at
BEFORE UPDATE ON public.corporate_gift_batches
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_gift_batch_items_updated_at
BEFORE UPDATE ON public.corporate_gift_batch_items
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_corporate_recipient_import_jobs_updated_at
BEFORE UPDATE ON public.corporate_recipient_import_jobs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ------------------------------------------------------------
-- 17. ENABLE ROW LEVEL SECURITY
-- ------------------------------------------------------------

ALTER TABLE public.corporate_accounts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_members
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_departments
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_billing_profiles
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_brand_profiles
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_gifting_campaigns
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_campaign_approvals
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_campaign_budgets
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_budget_ledger
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_recipient_lists
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_campaign_recipients
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_gift_batches
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_gift_batch_items
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_recipient_import_jobs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.corporate_account_events
ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 18. REMOVE DEFAULT CUSTOMER TABLE PRIVILEGES
-- ------------------------------------------------------------

REVOKE ALL ON
    public.corporate_accounts,
    public.corporate_members,
    public.corporate_departments,
    public.corporate_billing_profiles,
    public.corporate_brand_profiles,
    public.corporate_gifting_campaigns,
    public.corporate_campaign_approvals,
    public.corporate_campaign_budgets,
    public.corporate_budget_ledger,
    public.corporate_recipient_lists,
    public.corporate_campaign_recipients,
    public.corporate_gift_batches,
    public.corporate_gift_batch_items,
    public.corporate_recipient_import_jobs,
    public.corporate_account_events
FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 19. CORPORATE MEMBER READ POLICIES
-- ------------------------------------------------------------

CREATE POLICY corporate_members_select_own
ON public.corporate_members
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
);

CREATE POLICY corporate_accounts_select_member
ON public.corporate_accounts
FOR SELECT
TO authenticated
USING (
    owner_user_id = (SELECT auth.uid())
    OR EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id = corporate_accounts.id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
);

CREATE POLICY corporate_campaigns_select_member
ON public.corporate_gifting_campaigns
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id =
              corporate_gifting_campaigns.corporate_account_id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
    OR EXISTS (
        SELECT 1
        FROM public.corporate_accounts ca
        WHERE ca.id = corporate_gifting_campaigns.corporate_account_id
          AND ca.owner_user_id = (SELECT auth.uid())
    )
);

CREATE POLICY corporate_budgets_select_member
ON public.corporate_campaign_budgets
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id =
              corporate_campaign_budgets.corporate_account_id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
);

CREATE POLICY corporate_budget_ledger_select_member
ON public.corporate_budget_ledger
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id =
              corporate_budget_ledger.corporate_account_id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
);

CREATE POLICY corporate_account_events_select_member
ON public.corporate_account_events
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id =
              corporate_account_events.corporate_account_id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
);


-- ------------------------------------------------------------
-- 20. CUSTOMER GRANTS
-- ------------------------------------------------------------

GRANT SELECT
ON public.corporate_accounts,
   public.corporate_members,
   public.corporate_gifting_campaigns,
   public.corporate_campaign_budgets,
   public.corporate_budget_ledger,
   public.corporate_account_events
TO authenticated;


-- ------------------------------------------------------------
-- 21. SERVICE ROLE ACCESS
-- ------------------------------------------------------------

GRANT ALL PRIVILEGES ON
    public.corporate_accounts,
    public.corporate_members,
    public.corporate_departments,
    public.corporate_billing_profiles,
    public.corporate_brand_profiles,
    public.corporate_gifting_campaigns,
    public.corporate_campaign_approvals,
    public.corporate_campaign_budgets,
    public.corporate_budget_ledger,
    public.corporate_recipient_lists,
    public.corporate_campaign_recipients,
    public.corporate_gift_batches,
    public.corporate_gift_batch_items,
    public.corporate_recipient_import_jobs,
    public.corporate_account_events
TO service_role;


-- ------------------------------------------------------------
-- 22. TABLE COMMENTS
-- ------------------------------------------------------------

COMMENT ON TABLE public.corporate_accounts IS
'Business and organisational accounts using Rewario corporate gifting services.';

COMMENT ON TABLE public.corporate_members IS
'Users and their organisation-scoped roles within corporate accounts. These roles do not grant Rewario platform administration privileges.';

COMMENT ON TABLE public.corporate_departments IS
'Department structures within corporate customer accounts.';

COMMENT ON TABLE public.corporate_billing_profiles IS
'Corporate billing identities, addresses and currency preferences.';

COMMENT ON TABLE public.corporate_brand_profiles IS
'Approved company branding assets and personalisation settings for corporate gifts.';

COMMENT ON TABLE public.corporate_gifting_campaigns IS
'Corporate gifting campaigns supporting digital gifts, physical surprises or both.';

COMMENT ON TABLE public.corporate_campaign_approvals IS
'Multi-stage internal approval records for corporate gifting campaigns.';

COMMENT ON TABLE public.corporate_campaign_budgets IS
'Campaign-level corporate budgets with allocated, reserved, spent and released balances.';

COMMENT ON TABLE public.corporate_budget_ledger IS
'Auditable corporate campaign budget ledger. It is separate from customer wallets and gift-value ledgers.';

COMMENT ON TABLE public.corporate_recipient_lists IS
'Re-usable corporate recipient groups for bulk gifting campaigns.';

COMMENT ON TABLE public.corporate_campaign_recipients IS
'Recipient records and individual gifting instructions within corporate campaigns. Contains personal information and is restricted to backend access.';

COMMENT ON TABLE public.corporate_gift_batches IS
'Bulk corporate gift processing batches for digital and physical gifting.';

COMMENT ON TABLE public.corporate_gift_batch_items IS
'Individual recipient gift records linked to Rewario digital gifts or physical surprise orders.';

COMMENT ON TABLE public.corporate_recipient_import_jobs IS
'Secure tracking of corporate CSV and spreadsheet recipient imports.';

COMMENT ON TABLE public.corporate_account_events IS
'Corporate account, campaign, approval and budget activity history. Event metadata must be sanitised before customer display.';


-- ============================================================
-- END OF MIGRATION 020
-- ============================================================

