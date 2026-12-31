
-- ============================================================
-- REWARIO
-- STAGE 9.8.21
-- PRICING, FEES, COMMISSIONS AND PROMOTIONS
-- Migration: 021_pricing_and_promotions.sql
-- ============================================================


-- ------------------------------------------------------------
-- 1. PRICING CATEGORIES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pricing_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    category_code TEXT NOT NULL UNIQUE,

    category_name TEXT NOT NULL,

    description TEXT,

    service_type TEXT NOT NULL CHECK (
        service_type IN (
            'digital_gifts',
            'physical_surprises',
            'marketplace',
            'partner_services',
            'corporate_gifting',
            'delivery',
            'printing',
            'packaging',
            'general'
        )
    ),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pricing_categories_service
ON public.pricing_categories (
    service_type,
    is_active
);


-- ------------------------------------------------------------
-- 2. PRICING RULES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pricing_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    rule_code TEXT NOT NULL UNIQUE,

    rule_name TEXT NOT NULL,

    description TEXT,

    category_id UUID NOT NULL
        REFERENCES public.pricing_categories(id)
        ON DELETE RESTRICT,

    country_code CHAR(2),

    state_code TEXT,

    city_code TEXT,

    currency_code CHAR(3) NOT NULL,

    pricing_method TEXT NOT NULL CHECK (
        pricing_method IN (
            'fixed',
            'percentage',
            'tiered',
            'per_unit',
            'distance_based',
            'weight_based',
            'volume_based',
            'formula',
            'custom'
        )
    ),

    base_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (base_amount_minor >= 0),

    percentage_rate NUMERIC(12,6),

    minimum_amount_minor BIGINT
        CHECK (
            minimum_amount_minor IS NULL
            OR minimum_amount_minor >= 0
        ),

    maximum_amount_minor BIGINT
        CHECK (
            maximum_amount_minor IS NULL
            OR maximum_amount_minor >= 0
        ),

    minimum_quantity NUMERIC(14,4),

    maximum_quantity NUMERIC(14,4),

    pricing_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    priority INTEGER NOT NULL DEFAULT 100,

    valid_from TIMESTAMPTZ,

    valid_until TIMESTAMPTZ,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,

    created_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT pricing_rule_percentage_check
    CHECK (
        percentage_rate IS NULL
        OR percentage_rate >= 0
    ),

    CONSTRAINT pricing_rule_amount_range_check
    CHECK (
        maximum_amount_minor IS NULL
        OR minimum_amount_minor IS NULL
        OR maximum_amount_minor >= minimum_amount_minor
    ),

    CONSTRAINT pricing_rule_quantity_range_check
    CHECK (
        maximum_quantity IS NULL
        OR minimum_quantity IS NULL
        OR maximum_quantity >= minimum_quantity
    ),

    CONSTRAINT pricing_rule_date_range_check
    CHECK (
        valid_until IS NULL
        OR valid_from IS NULL
        OR valid_until > valid_from
    )
);

CREATE INDEX IF NOT EXISTS idx_pricing_rules_lookup
ON public.pricing_rules (
    category_id,
    country_code,
    currency_code,
    is_active,
    priority
);

CREATE INDEX IF NOT EXISTS idx_pricing_rules_location
ON public.pricing_rules (
    country_code,
    state_code,
    city_code
);


-- ------------------------------------------------------------
-- 3. PRICING COMPONENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pricing_components (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    component_code TEXT NOT NULL UNIQUE,

    component_name TEXT NOT NULL,

    description TEXT,

    component_type TEXT NOT NULL CHECK (
        component_type IN (
            'gift_value',
            'rewario_service_fee',
            'payment_processing_fee',
            'printing_fee',
            'packaging_fee',
            'delivery_fee',
            'procurement_fee',
            'premium_design_fee',
            'partner_fee',
            'tax',
            'discount',
            'commission',
            'other'
        )
    ),

    calculation_method TEXT NOT NULL CHECK (
        calculation_method IN (
            'fixed',
            'percentage',
            'per_unit',
            'custom'
        )
    ),

    is_customer_visible BOOLEAN NOT NULL DEFAULT TRUE,

    is_taxable BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    component_settings JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pricing_components_type
ON public.pricing_components (
    component_type,
    is_active
);


-- ------------------------------------------------------------
-- 4. PRICING RULE COMPONENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.pricing_rule_components (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    pricing_rule_id UUID NOT NULL
        REFERENCES public.pricing_rules(id)
        ON DELETE RESTRICT,

    component_id UUID NOT NULL
        REFERENCES public.pricing_components(id)
        ON DELETE RESTRICT,

    calculation_order INTEGER NOT NULL DEFAULT 1,

    amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (amount_minor >= 0),

    percentage_rate NUMERIC(12,6),

    minimum_amount_minor BIGINT,

    maximum_amount_minor BIGINT,

    component_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT pricing_rule_component_unique
    UNIQUE (
        pricing_rule_id,
        component_id
    ),

    CONSTRAINT pricing_rule_component_percentage_check
    CHECK (
        percentage_rate IS NULL
        OR percentage_rate >= 0
    ),

    CONSTRAINT pricing_rule_component_minimum_check
    CHECK (
        minimum_amount_minor IS NULL
        OR minimum_amount_minor >= 0
    ),

    CONSTRAINT pricing_rule_component_maximum_check
    CHECK (
        maximum_amount_minor IS NULL
        OR maximum_amount_minor >= 0
    ),

    CONSTRAINT pricing_rule_component_range_check
    CHECK (
        maximum_amount_minor IS NULL
        OR minimum_amount_minor IS NULL
        OR maximum_amount_minor >= minimum_amount_minor
    )
);

CREATE INDEX IF NOT EXISTS idx_pricing_rule_components_rule
ON public.pricing_rule_components (
    pricing_rule_id,
    calculation_order
);


-- ------------------------------------------------------------
-- 5. PRICE QUOTES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.price_quotes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    quote_reference TEXT NOT NULL UNIQUE,

    user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    corporate_account_id UUID
        REFERENCES public.corporate_accounts(id)
        ON DELETE SET NULL,

    service_type TEXT NOT NULL CHECK (
        service_type IN (
            'digital_gifts',
            'physical_surprises',
            'marketplace',
            'partner_services',
            'corporate_gifting',
            'delivery',
            'printing',
            'packaging',
            'general'
        )
    ),

    related_entity_type TEXT,

    related_entity_id UUID,

    digital_gift_id UUID
        REFERENCES public.digital_gifts(id)
        ON DELETE SET NULL,

    surprise_order_id UUID
        REFERENCES public.surprise_orders(id)
        ON DELETE SET NULL,

    partner_service_order_id UUID
        REFERENCES public.partner_service_orders(id)
        ON DELETE SET NULL,

    currency_code CHAR(3) NOT NULL,

    subtotal_minor BIGINT NOT NULL DEFAULT 0
        CHECK (subtotal_minor >= 0),

    fees_minor BIGINT NOT NULL DEFAULT 0
        CHECK (fees_minor >= 0),

    discount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (discount_minor >= 0),

    tax_minor BIGINT NOT NULL DEFAULT 0
        CHECK (tax_minor >= 0),

    total_minor BIGINT NOT NULL DEFAULT 0
        CHECK (total_minor >= 0),

    quote_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        quote_status IN (
            'draft',
            'calculated',
            'accepted',
            'expired',
            'cancelled',
            'converted'
        )
    ),

    pricing_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,

    calculation_version TEXT,

    idempotency_key TEXT UNIQUE,

    valid_until TIMESTAMPTZ,

    accepted_at TIMESTAMPTZ,

    converted_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT price_quote_total_check
    CHECK (
        total_minor = subtotal_minor + fees_minor
                      + tax_minor - discount_minor
    )
);

CREATE INDEX IF NOT EXISTS idx_price_quotes_user
ON public.price_quotes (
    user_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_price_quotes_corporate
ON public.price_quotes (
    corporate_account_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_price_quotes_status
ON public.price_quotes (
    quote_status,
    valid_until
);


-- ------------------------------------------------------------
-- 6. PRICE QUOTE ITEMS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.price_quote_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    quote_id UUID NOT NULL
        REFERENCES public.price_quotes(id)
        ON DELETE RESTRICT,

    pricing_rule_id UUID
        REFERENCES public.pricing_rules(id)
        ON DELETE SET NULL,

    component_id UUID
        REFERENCES public.pricing_components(id)
        ON DELETE SET NULL,

    item_code TEXT NOT NULL,

    item_description TEXT NOT NULL,

    component_type TEXT NOT NULL,

    quantity NUMERIC(14,4) NOT NULL DEFAULT 1
        CHECK (quantity >= 0),

    unit_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (unit_amount_minor >= 0),

    gross_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (gross_amount_minor >= 0),

    discount_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (discount_amount_minor >= 0),

    tax_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (tax_amount_minor >= 0),

    net_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (net_amount_minor >= 0),

    is_customer_visible BOOLEAN NOT NULL DEFAULT TRUE,

    item_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT price_quote_item_amount_check
    CHECK (
        net_amount_minor =
        gross_amount_minor - discount_amount_minor
        + tax_amount_minor
    )
);

CREATE INDEX IF NOT EXISTS idx_price_quote_items_quote
ON public.price_quote_items (
    quote_id
);


-- ------------------------------------------------------------
-- 7. COMMISSION PLANS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.commission_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    plan_code TEXT NOT NULL UNIQUE,

    plan_name TEXT NOT NULL,

    description TEXT,

    beneficiary_type TEXT NOT NULL CHECK (
        beneficiary_type IN (
            'merchant',
            'supplier',
            'partner',
            'affiliate',
            'corporate',
            'other'
        )
    ),

    service_type TEXT NOT NULL CHECK (
        service_type IN (
            'digital_gifts',
            'physical_surprises',
            'marketplace',
            'partner_services',
            'corporate_gifting',
            'delivery',
            'general'
        )
    ),

    country_code CHAR(2),

    currency_code CHAR(3) NOT NULL,

    calculation_method TEXT NOT NULL CHECK (
        calculation_method IN (
            'fixed',
            'percentage',
            'tiered',
            'hybrid',
            'custom'
        )
    ),

    fixed_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (fixed_amount_minor >= 0),

    percentage_rate NUMERIC(12,6),

    minimum_commission_minor BIGINT,

    maximum_commission_minor BIGINT,

    calculation_basis TEXT NOT NULL DEFAULT 'eligible_amount'
        CHECK (
            calculation_basis IN (
                'eligible_amount',
                'gross_amount',
                'net_amount',
                'service_fee',
                'quantity',
                'custom'
            )
        ),

    plan_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    priority INTEGER NOT NULL DEFAULT 100,

    valid_from TIMESTAMPTZ,

    valid_until TIMESTAMPTZ,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT commission_plan_percentage_check
    CHECK (
        percentage_rate IS NULL
        OR percentage_rate >= 0
    ),

    CONSTRAINT commission_plan_minimum_check
    CHECK (
        minimum_commission_minor IS NULL
        OR minimum_commission_minor >= 0
    ),

    CONSTRAINT commission_plan_maximum_check
    CHECK (
        maximum_commission_minor IS NULL
        OR maximum_commission_minor >= 0
    ),

    CONSTRAINT commission_plan_range_check
    CHECK (
        maximum_commission_minor IS NULL
        OR minimum_commission_minor IS NULL
        OR maximum_commission_minor >= minimum_commission_minor
    ),

    CONSTRAINT commission_plan_date_check
    CHECK (
        valid_until IS NULL
        OR valid_from IS NULL
        OR valid_until > valid_from
    )
);

CREATE INDEX IF NOT EXISTS idx_commission_plans_lookup
ON public.commission_plans (
    beneficiary_type,
    service_type,
    country_code,
    is_active,
    priority
);


-- ------------------------------------------------------------
-- 8. COMMISSION ENTRIES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.commission_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    commission_reference TEXT NOT NULL UNIQUE,

    commission_plan_id UUID
        REFERENCES public.commission_plans(id)
        ON DELETE RESTRICT,

    beneficiary_type TEXT NOT NULL CHECK (
        beneficiary_type IN (
            'merchant',
            'supplier',
            'partner',
            'affiliate',
            'corporate',
            'other'
        )
    ),

    beneficiary_id UUID NOT NULL,

    service_type TEXT NOT NULL,

    related_entity_type TEXT,

    related_entity_id UUID,

    payment_transaction_id UUID
        REFERENCES public.payment_transactions(id)
        ON DELETE SET NULL,

    currency_code CHAR(3) NOT NULL,

    calculation_basis_minor BIGINT NOT NULL DEFAULT 0
        CHECK (calculation_basis_minor >= 0),

    commission_amount_minor BIGINT NOT NULL
        CHECK (commission_amount_minor >= 0),

    entry_type TEXT NOT NULL CHECK (
        entry_type IN (
            'earned',
            'adjustment',
            'reversal'
        )
    ),

    entry_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            entry_status IN (
                'pending',
                'approved',
                'payable',
                'paid',
                'held',
                'cancelled',
                'reversed'
            )
        ),

    idempotency_key TEXT NOT NULL UNIQUE,

    original_entry_id UUID
        REFERENCES public.commission_entries(id)
        ON DELETE RESTRICT,

    description TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    earned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    approved_at TIMESTAMPTZ,

    paid_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_commission_entries_beneficiary
ON public.commission_entries (
    beneficiary_type,
    beneficiary_id,
    entry_status,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_commission_entries_transaction
ON public.commission_entries (
    payment_transaction_id
);

CREATE INDEX IF NOT EXISTS idx_commission_entries_related_entity
ON public.commission_entries (
    related_entity_type,
    related_entity_id
);


-- ------------------------------------------------------------
-- 9. PROMOTION CAMPAIGNS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.promotion_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    campaign_code TEXT NOT NULL UNIQUE,

    campaign_name TEXT NOT NULL,

    description TEXT,

    promotion_type TEXT NOT NULL CHECK (
        promotion_type IN (
            'percentage_discount',
            'fixed_discount',
            'free_delivery',
            'reduced_service_fee',
            'bonus_gift',
            'special_price',
            'custom'
        )
    ),

    service_types TEXT[] NOT NULL DEFAULT '{}',

    discount_percentage NUMERIC(12,6),

    discount_amount_minor BIGINT,

    maximum_discount_minor BIGINT,

    minimum_order_amount_minor BIGINT,

    currency_code CHAR(3),

    country_codes CHAR(2)[] NOT NULL DEFAULT '{}',

    starts_at TIMESTAMPTZ NOT NULL,

    ends_at TIMESTAMPTZ NOT NULL,

    total_redemption_limit INTEGER,

    per_user_redemption_limit INTEGER NOT NULL DEFAULT 1
        CHECK (per_user_redemption_limit >= 1),

    total_redemptions INTEGER NOT NULL DEFAULT 0
        CHECK (total_redemptions >= 0),

    promotion_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            promotion_status IN (
                'draft',
                'scheduled',
                'active',
                'paused',
                'exhausted',
                'expired',
                'cancelled'
            )
        ),

    is_public BOOLEAN NOT NULL DEFAULT FALSE,

    requires_code BOOLEAN NOT NULL DEFAULT TRUE,

    allow_combination BOOLEAN NOT NULL DEFAULT FALSE,

    promotion_configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT promotion_campaign_dates_check
    CHECK (ends_at > starts_at),

    CONSTRAINT promotion_campaign_percentage_check
    CHECK (
        discount_percentage IS NULL
        OR discount_percentage BETWEEN 0 AND 100
    ),

    CONSTRAINT promotion_campaign_amount_check
    CHECK (
        discount_amount_minor IS NULL
        OR discount_amount_minor >= 0
    ),

    CONSTRAINT promotion_campaign_max_discount_check
    CHECK (
        maximum_discount_minor IS NULL
        OR maximum_discount_minor >= 0
    ),

    CONSTRAINT promotion_campaign_minimum_order_check
    CHECK (
        minimum_order_amount_minor IS NULL
        OR minimum_order_amount_minor >= 0
    ),

    CONSTRAINT promotion_campaign_total_limit_check
    CHECK (
        total_redemption_limit IS NULL
        OR total_redemption_limit >= 1
    ),

    CONSTRAINT promotion_campaign_redemption_count_check
    CHECK (
        total_redemption_limit IS NULL
        OR total_redemptions <= total_redemption_limit
    )
);

CREATE INDEX IF NOT EXISTS idx_promotion_campaigns_active
ON public.promotion_campaigns (
    promotion_status,
    starts_at,
    ends_at
);


-- ------------------------------------------------------------
-- 10. PROMOTION CODES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.promotion_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    promotion_campaign_id UUID NOT NULL
        REFERENCES public.promotion_campaigns(id)
        ON DELETE RESTRICT,

    promotion_code TEXT NOT NULL UNIQUE,

    code_type TEXT NOT NULL DEFAULT 'general'
        CHECK (
            code_type IN (
                'general',
                'single_use',
                'user_specific',
                'corporate',
                'affiliate',
                'referral'
            )
        ),

    assigned_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    assigned_corporate_account_id UUID
        REFERENCES public.corporate_accounts(id)
        ON DELETE SET NULL,

    maximum_uses INTEGER,

    usage_count INTEGER NOT NULL DEFAULT 0
        CHECK (usage_count >= 0),

    valid_from TIMESTAMPTZ,

    valid_until TIMESTAMPTZ,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT promotion_code_usage_limit_check
    CHECK (
        maximum_uses IS NULL
        OR maximum_uses >= 1
    ),

    CONSTRAINT promotion_code_usage_count_check
    CHECK (
        maximum_uses IS NULL
        OR usage_count <= maximum_uses
    ),

    CONSTRAINT promotion_code_date_check
    CHECK (
        valid_until IS NULL
        OR valid_from IS NULL
        OR valid_until > valid_from
    )
);

CREATE INDEX IF NOT EXISTS idx_promotion_codes_campaign
ON public.promotion_codes (
    promotion_campaign_id,
    is_active
);


-- ------------------------------------------------------------
-- 11. PROMOTION ELIGIBILITY RULES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.promotion_eligibility_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    promotion_campaign_id UUID NOT NULL
        REFERENCES public.promotion_campaigns(id)
        ON DELETE RESTRICT,

    rule_type TEXT NOT NULL CHECK (
        rule_type IN (
            'new_customer',
            'existing_customer',
            'minimum_spend',
            'specific_country',
            'specific_service',
            'specific_product',
            'corporate_account',
            'specific_user',
            'first_transaction',
            'payment_method',
            'custom'
        )
    ),

    operator TEXT NOT NULL DEFAULT 'equals'
        CHECK (
            operator IN (
                'equals',
                'not_equals',
                'greater_than',
                'greater_than_or_equal',
                'less_than',
                'less_than_or_equal',
                'in',
                'not_in',
                'contains',
                'custom'
            )
        ),

    rule_value JSONB NOT NULL DEFAULT '{}'::JSONB,

    is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_promotion_eligibility_campaign
ON public.promotion_eligibility_rules (
    promotion_campaign_id,
    is_active
);


-- ------------------------------------------------------------
-- 12. PROMOTION REDEMPTIONS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.promotion_redemptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    promotion_campaign_id UUID NOT NULL
        REFERENCES public.promotion_campaigns(id)
        ON DELETE RESTRICT,

    promotion_code_id UUID
        REFERENCES public.promotion_codes(id)
        ON DELETE RESTRICT,

    user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    corporate_account_id UUID
        REFERENCES public.corporate_accounts(id)
        ON DELETE SET NULL,

    price_quote_id UUID
        REFERENCES public.price_quotes(id)
        ON DELETE SET NULL,

    payment_transaction_id UUID
        REFERENCES public.payment_transactions(id)
        ON DELETE SET NULL,

    related_entity_type TEXT,

    related_entity_id UUID,

    currency_code CHAR(3) NOT NULL,

    original_amount_minor BIGINT NOT NULL
        CHECK (original_amount_minor >= 0),

    discount_amount_minor BIGINT NOT NULL
        CHECK (discount_amount_minor >= 0),

    final_amount_minor BIGINT NOT NULL
        CHECK (final_amount_minor >= 0),

    redemption_status TEXT NOT NULL DEFAULT 'reserved'
        CHECK (
            redemption_status IN (
                'reserved',
                'applied',
                'completed',
                'released',
                'cancelled',
                'reversed'
            )
        ),

    idempotency_key TEXT NOT NULL UNIQUE,

    redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    completed_at TIMESTAMPTZ,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT promotion_redemption_amount_check
    CHECK (
        final_amount_minor =
        original_amount_minor - discount_amount_minor
    )
);

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_campaign
ON public.promotion_redemptions (
    promotion_campaign_id,
    redemption_status,
    redeemed_at DESC
);

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_user
ON public.promotion_redemptions (
    user_id,
    redeemed_at DESC
);

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_corporate
ON public.promotion_redemptions (
    corporate_account_id,
    redeemed_at DESC
);


-- ------------------------------------------------------------
-- 13. UPDATED_AT TRIGGERS
-- ------------------------------------------------------------

CREATE TRIGGER set_pricing_categories_updated_at
BEFORE UPDATE ON public.pricing_categories
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_pricing_rules_updated_at
BEFORE UPDATE ON public.pricing_rules
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_pricing_components_updated_at
BEFORE UPDATE ON public.pricing_components
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_pricing_rule_components_updated_at
BEFORE UPDATE ON public.pricing_rule_components
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_price_quotes_updated_at
BEFORE UPDATE ON public.price_quotes
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_commission_plans_updated_at
BEFORE UPDATE ON public.commission_plans
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_promotion_campaigns_updated_at
BEFORE UPDATE ON public.promotion_campaigns
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_promotion_codes_updated_at
BEFORE UPDATE ON public.promotion_codes
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_promotion_eligibility_rules_updated_at
BEFORE UPDATE ON public.promotion_eligibility_rules
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ------------------------------------------------------------
-- 14. ENABLE ROW LEVEL SECURITY
-- ------------------------------------------------------------

ALTER TABLE public.pricing_categories
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.pricing_rules
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.pricing_components
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.pricing_rule_components
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.price_quotes
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.price_quote_items
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commission_plans
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commission_entries
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.promotion_campaigns
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.promotion_codes
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.promotion_eligibility_rules
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.promotion_redemptions
ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 15. REMOVE DEFAULT CUSTOMER TABLE PRIVILEGES
-- ------------------------------------------------------------

REVOKE ALL ON
    public.pricing_categories,
    public.pricing_rules,
    public.pricing_components,
    public.pricing_rule_components,
    public.price_quotes,
    public.price_quote_items,
    public.commission_plans,
    public.commission_entries,
    public.promotion_campaigns,
    public.promotion_codes,
    public.promotion_eligibility_rules,
    public.promotion_redemptions
FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 16. CUSTOMER PRICE QUOTE ACCESS
-- ------------------------------------------------------------

CREATE POLICY price_quotes_select_own
ON public.price_quotes
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
);

CREATE POLICY price_quote_items_select_own
ON public.price_quote_items
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.price_quotes pq
        WHERE pq.id = price_quote_items.quote_id
          AND pq.user_id = (SELECT auth.uid())
    )
);


-- ------------------------------------------------------------
-- 17. CUSTOMER PROMOTION REDEMPTION ACCESS
-- ------------------------------------------------------------

CREATE POLICY promotion_redemptions_select_own
ON public.promotion_redemptions
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
);

CREATE POLICY promotion_redemptions_select_corporate_member
ON public.promotion_redemptions
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.corporate_members cm
        WHERE cm.corporate_account_id =
              promotion_redemptions.corporate_account_id
          AND cm.user_id = (SELECT auth.uid())
          AND cm.member_status = 'active'
    )
);


-- ------------------------------------------------------------
-- 18. CUSTOMER GRANTS
-- ------------------------------------------------------------

GRANT SELECT
ON public.price_quotes,
   public.price_quote_items,
   public.promotion_redemptions
TO authenticated;


-- ------------------------------------------------------------
-- 19. SERVICE ROLE ACCESS
-- ------------------------------------------------------------

GRANT ALL PRIVILEGES ON
    public.pricing_categories,
    public.pricing_rules,
    public.pricing_components,
    public.pricing_rule_components,
    public.price_quotes,
    public.price_quote_items,
    public.commission_plans,
    public.commission_entries,
    public.promotion_campaigns,
    public.promotion_codes,
    public.promotion_eligibility_rules,
    public.promotion_redemptions
TO service_role;


-- ------------------------------------------------------------
-- 20. TABLE COMMENTS
-- ------------------------------------------------------------

COMMENT ON TABLE public.pricing_categories IS
'Service and product categories governed by Rewario pricing rules.';

COMMENT ON TABLE public.pricing_rules IS
'Country, currency, location and service-specific pricing rules.';

COMMENT ON TABLE public.pricing_components IS
'Reusable pricing components including Rewario fees, printing, packaging, delivery, taxes and discounts.';

COMMENT ON TABLE public.pricing_rule_components IS
'Individual fee components attached to pricing rules.';

COMMENT ON TABLE public.price_quotes IS
'Calculated and versioned customer or corporate price quotations.';

COMMENT ON TABLE public.price_quote_items IS
'Itemised price calculation snapshots for individual quotations.';

COMMENT ON TABLE public.commission_plans IS
'Negotiated commission arrangements for merchants, suppliers, partners, affiliates and corporate relationships.';

COMMENT ON TABLE public.commission_entries IS
'Commission earnings, adjustments and reversals. This ledger is separate from customer gift-value accounting.';

COMMENT ON TABLE public.promotion_campaigns IS
'Promotional campaigns with service, country, date and redemption restrictions.';

COMMENT ON TABLE public.promotion_codes IS
'General, single-use, assigned and corporate promotional codes.';

COMMENT ON TABLE public.promotion_eligibility_rules IS
'Conditions that determine whether a customer or transaction qualifies for a promotion.';

COMMENT ON TABLE public.promotion_redemptions IS
'Reserved, applied, completed and reversed promotional discounts.';


-- ============================================================
-- END OF MIGRATION 021
-- ============================================================

