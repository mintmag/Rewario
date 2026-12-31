
-- ============================================================
-- REWARIO
-- STAGE 9.8.12
-- MARKETPLACE, PRODUCTS, SUPPLIERS AND MERCHANT CATALOGUE
-- Migration: 012_marketplace.sql
--
-- IMPORTANT:
-- Supplier relationships are separate from merchant
-- redemption and settlement relationships.
-- ============================================================


-- ============================================================
-- 1. MARKETPLACE CATEGORIES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.marketplace_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    parent_category_id UUID
        REFERENCES public.marketplace_categories(id)
        ON DELETE RESTRICT,

    category_name TEXT NOT NULL
        CHECK (LENGTH(TRIM(category_name)) BETWEEN 2 AND 100),

    category_slug TEXT NOT NULL UNIQUE,

    description TEXT,

    icon_name TEXT,

    display_order INTEGER NOT NULL DEFAULT 0,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT marketplace_category_not_self_parent
        CHECK (
            parent_category_id IS NULL
            OR parent_category_id <> id
        )
);

CREATE INDEX IF NOT EXISTS idx_marketplace_categories_parent
    ON public.marketplace_categories(parent_category_id);

CREATE INDEX IF NOT EXISTS idx_marketplace_categories_active
    ON public.marketplace_categories(is_active, display_order);


-- ============================================================
-- 2. SUPPLIERS
-- Suppliers are businesses that provide products to Rewario.
-- They are not automatically redemption merchants.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.suppliers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    supplier_reference TEXT NOT NULL UNIQUE,

    legal_business_name TEXT NOT NULL
        CHECK (
            LENGTH(TRIM(legal_business_name)) BETWEEN 2 AND 200
        ),

    trading_name TEXT,

    business_type TEXT NOT NULL DEFAULT 'other'
        CHECK (
            business_type IN (
                'manufacturer',
                'distributor',
                'wholesaler',
                'retailer',
                'brand_owner',
                'individual_vendor',
                'other'
            )
        ),

    registration_number TEXT,

    tax_identification_number TEXT,

    country_code CHAR(2) NOT NULL,

    business_email TEXT,

    business_phone TEXT,

    website_url TEXT,

    business_address TEXT,

    contact_person_name TEXT,

    contact_person_email TEXT,

    contact_person_phone TEXT,

    verification_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            verification_status IN (
                'pending',
                'under_review',
                'verified',
                'rejected',
                'suspended'
            )
        ),

    supplier_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            supplier_status IN (
                'pending',
                'active',
                'inactive',
                'suspended',
                'terminated'
            )
        ),

    onboarding_completed_at TIMESTAMPTZ,

    verified_at TIMESTAMPTZ,

    verified_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    agreement_status TEXT NOT NULL DEFAULT 'not_signed'
        CHECK (
            agreement_status IN (
                'not_signed',
                'pending',
                'signed',
                'expired',
                'terminated'
            )
        ),

    agreement_signed_at TIMESTAMPTZ,

    default_currency_code CHAR(3)
        REFERENCES public.currencies(currency_code),

    commission_model TEXT NOT NULL DEFAULT 'negotiated'
        CHECK (
            commission_model IN (
                'fixed_commission',
                'percentage',
                'wholesale_price',
                'negotiated'
            )
        ),

    commission_value NUMERIC(12,4)
        CHECK (
            commission_value IS NULL
            OR commission_value >= 0
        ),

    internal_notes TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_suppliers_country
    ON public.suppliers(country_code);

CREATE INDEX IF NOT EXISTS idx_suppliers_status
    ON public.suppliers(supplier_status);

CREATE INDEX IF NOT EXISTS idx_suppliers_verification
    ON public.suppliers(verification_status);

CREATE INDEX IF NOT EXISTS idx_suppliers_created
    ON public.suppliers(created_at DESC);


-- ============================================================
-- 3. SUPPLIER MEMBERS
-- Allows approved supplier staff to access supplier functions.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.supplier_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    supplier_id UUID NOT NULL
        REFERENCES public.suppliers(id) ON DELETE RESTRICT,

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    member_role TEXT NOT NULL DEFAULT 'staff'
        CHECK (
            member_role IN (
                'owner',
                'manager',
                'catalogue_manager',
                'inventory_manager',
                'staff'
            )
        ),

    membership_status TEXT NOT NULL DEFAULT 'invited'
        CHECK (
            membership_status IN (
                'invited',
                'active',
                'suspended',
                'removed'
            )
        ),

    can_manage_products BOOLEAN NOT NULL DEFAULT FALSE,

    can_manage_inventory BOOLEAN NOT NULL DEFAULT FALSE,

    can_manage_prices BOOLEAN NOT NULL DEFAULT FALSE,

    can_manage_staff BOOLEAN NOT NULL DEFAULT FALSE,

    invited_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    joined_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (supplier_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_supplier_members_user
    ON public.supplier_members(user_id);

CREATE INDEX IF NOT EXISTS idx_supplier_members_supplier
    ON public.supplier_members(supplier_id);


-- ============================================================
-- 4. MARKETPLACE PRODUCTS
-- Canonical product catalogue managed by Rewario.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.marketplace_products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    product_reference TEXT NOT NULL UNIQUE,

    category_id UUID NOT NULL
        REFERENCES public.marketplace_categories(id)
        ON DELETE RESTRICT,

    product_name TEXT NOT NULL
        CHECK (
            LENGTH(TRIM(product_name)) BETWEEN 2 AND 250
        ),

    product_slug TEXT NOT NULL UNIQUE,

    brand_name TEXT,

    short_description TEXT,

    full_description TEXT,

    product_type TEXT NOT NULL DEFAULT 'physical'
        CHECK (
            product_type IN (
                'physical',
                'digital',
                'voucher',
                'subscription',
                'service'
            )
        ),

    condition_type TEXT NOT NULL DEFAULT 'new'
        CHECK (
            condition_type IN (
                'new',
                'refurbished',
                'used',
                'not_applicable'
            )
        ),

    product_unit TEXT NOT NULL DEFAULT 'piece',

    is_gift_eligible BOOLEAN NOT NULL DEFAULT TRUE,

    is_marketplace_eligible BOOLEAN NOT NULL DEFAULT TRUE,

    requires_procurement BOOLEAN NOT NULL DEFAULT TRUE,

    requires_delivery BOOLEAN NOT NULL DEFAULT TRUE,

    requires_serial_number BOOLEAN NOT NULL DEFAULT FALSE,

    warranty_information TEXT,

    specifications JSONB NOT NULL DEFAULT '{}'::JSONB,

    product_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            product_status IN (
                'draft',
                'under_review',
                'published',
                'rejected',
                'suspended',
                'archived'
            )
        ),

    published_at TIMESTAMPTZ,

    reviewed_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    reviewed_at TIMESTAMPTZ,

    rejection_reason TEXT,

    created_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_marketplace_products_category
    ON public.marketplace_products(category_id);

CREATE INDEX IF NOT EXISTS idx_marketplace_products_status
    ON public.marketplace_products(product_status);

CREATE INDEX IF NOT EXISTS idx_marketplace_products_type
    ON public.marketplace_products(product_type);

CREATE INDEX IF NOT EXISTS idx_marketplace_products_gift_eligible
    ON public.marketplace_products(is_gift_eligible)
    WHERE is_gift_eligible = TRUE;

CREATE INDEX IF NOT EXISTS idx_marketplace_products_published
    ON public.marketplace_products(published_at DESC)
    WHERE product_status = 'published';


-- ============================================================
-- 5. PRODUCT VARIANTS
-- Supports sizes, colours, models and other selectable options.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.marketplace_product_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    product_id UUID NOT NULL
        REFERENCES public.marketplace_products(id)
        ON DELETE RESTRICT,

    variant_reference TEXT NOT NULL UNIQUE,

    variant_name TEXT NOT NULL,

    sku TEXT,

    barcode TEXT,

    attributes JSONB NOT NULL DEFAULT '{}'::JSONB,

    is_default BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    display_order INTEGER NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_marketplace_variants_product
    ON public.marketplace_product_variants(product_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_marketplace_variant_default
    ON public.marketplace_product_variants(product_id)
    WHERE is_default = TRUE;


-- ============================================================
-- 6. SUPPLIER PRODUCT OFFERS
-- A supplier's individual offer for a catalogue product.
-- Multiple suppliers may offer the same product.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.supplier_product_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    offer_reference TEXT NOT NULL UNIQUE,

    supplier_id UUID NOT NULL
        REFERENCES public.suppliers(id) ON DELETE RESTRICT,

    product_id UUID NOT NULL
        REFERENCES public.marketplace_products(id) ON DELETE RESTRICT,

    variant_id UUID
        REFERENCES public.marketplace_product_variants(id)
        ON DELETE RESTRICT,

    supplier_sku TEXT,

    supplier_product_name TEXT,

    supplier_description TEXT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code),

    supplier_price_minor BIGINT NOT NULL
        CHECK (supplier_price_minor >= 0),

    recommended_retail_price_minor BIGINT
        CHECK (
            recommended_retail_price_minor IS NULL
            OR recommended_retail_price_minor >= 0
        ),

    minimum_order_quantity INTEGER NOT NULL DEFAULT 1
        CHECK (minimum_order_quantity > 0),

    available_quantity BIGINT
        CHECK (
            available_quantity IS NULL
            OR available_quantity >= 0
        ),

    stock_status TEXT NOT NULL DEFAULT 'unknown'
        CHECK (
            stock_status IN (
                'in_stock',
                'low_stock',
                'out_of_stock',
                'preorder',
                'made_to_order',
                'unknown'
            )
        ),

    lead_time_days INTEGER
        CHECK (
            lead_time_days IS NULL
            OR lead_time_days >= 0
        ),

    offer_status TEXT NOT NULL DEFAULT 'submitted'
        CHECK (
            offer_status IN (
                'submitted',
                'under_review',
                'approved',
                'rejected',
                'suspended',
                'archived'
            )
        ),

    approved_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    approved_at TIMESTAMPTZ,

    rejection_reason TEXT,

    is_preferred_supplier BOOLEAN NOT NULL DEFAULT FALSE,

    valid_from TIMESTAMPTZ,

    valid_until TIMESTAMPTZ,

    last_stock_update_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT supplier_offer_validity_check
        CHECK (
            valid_until IS NULL
            OR valid_from IS NULL
            OR valid_until > valid_from
        )
);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_supplier
    ON public.supplier_product_offers(supplier_id);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_product
    ON public.supplier_product_offers(product_id);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_status
    ON public.supplier_product_offers(offer_status);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_stock
    ON public.supplier_product_offers(stock_status);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_currency
    ON public.supplier_product_offers(currency_code);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_approved
    ON public.supplier_product_offers(product_id, supplier_price_minor)
    WHERE offer_status = 'approved';


-- ============================================================
-- 7. PRODUCT SUBMISSIONS
-- Allows suppliers to propose products not yet in the catalogue.
-- Rewario reviews and creates the canonical product.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.supplier_product_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    submission_reference TEXT NOT NULL UNIQUE,

    supplier_id UUID NOT NULL
        REFERENCES public.suppliers(id) ON DELETE RESTRICT,

    submitted_by UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,

    proposed_category_id UUID
        REFERENCES public.marketplace_categories(id)
        ON DELETE RESTRICT,

    proposed_product_name TEXT NOT NULL
        CHECK (
            LENGTH(TRIM(proposed_product_name)) BETWEEN 2 AND 250
        ),

    proposed_brand_name TEXT,

    proposed_description TEXT,

    proposed_product_type TEXT NOT NULL DEFAULT 'physical'
        CHECK (
            proposed_product_type IN (
                'physical',
                'digital',
                'voucher',
                'subscription',
                'service'
            )
        ),

    proposed_specifications JSONB NOT NULL DEFAULT '{}'::JSONB,

    proposed_sku TEXT,

    proposed_barcode TEXT,

    proposed_currency_code CHAR(3)
        REFERENCES public.currencies(currency_code),

    proposed_supplier_price_minor BIGINT
        CHECK (
            proposed_supplier_price_minor IS NULL
            OR proposed_supplier_price_minor >= 0
        ),

    submission_status TEXT NOT NULL DEFAULT 'submitted'
        CHECK (
            submission_status IN (
                'submitted',
                'under_review',
                'approved',
                'rejected',
                'withdrawn'
            )
        ),

    resulting_product_id UUID
        REFERENCES public.marketplace_products(id)
        ON DELETE RESTRICT,

    reviewed_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    reviewed_at TIMESTAMPTZ,

    review_notes TEXT,

    rejection_reason TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT approved_submission_product_check
        CHECK (
            submission_status <> 'approved'
            OR resulting_product_id IS NOT NULL
        )
);

CREATE INDEX IF NOT EXISTS idx_supplier_submissions_supplier
    ON public.supplier_product_submissions(supplier_id);

CREATE INDEX IF NOT EXISTS idx_supplier_submissions_status
    ON public.supplier_product_submissions(submission_status);

CREATE INDEX IF NOT EXISTS idx_supplier_submissions_product
    ON public.supplier_product_submissions(resulting_product_id);


-- ============================================================
-- 8. MARKETPLACE PRODUCT MEDIA
-- Product images and visual assets stored in object storage.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.marketplace_product_media (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    product_id UUID NOT NULL
        REFERENCES public.marketplace_products(id)
        ON DELETE RESTRICT,

    variant_id UUID
        REFERENCES public.marketplace_product_variants(id)
        ON DELETE RESTRICT,

    storage_bucket TEXT NOT NULL,

    storage_path TEXT NOT NULL,

    media_type TEXT NOT NULL DEFAULT 'image'
        CHECK (
            media_type IN (
                'image',
                'video'
            )
        ),

    mime_type TEXT NOT NULL,

    file_size_bytes BIGINT
        CHECK (
            file_size_bytes IS NULL
            OR file_size_bytes > 0
        ),

    width INTEGER
        CHECK (width IS NULL OR width > 0),

    height INTEGER
        CHECK (height IS NULL OR height > 0),

    alt_text TEXT,

    display_order INTEGER NOT NULL DEFAULT 0,

    is_primary BOOLEAN NOT NULL DEFAULT FALSE,

    is_published BOOLEAN NOT NULL DEFAULT FALSE,

    created_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT marketplace_media_storage_path_check
        CHECK (
            storage_path !~* '^https?://'
            AND LENGTH(TRIM(storage_path)) > 0
        ),

    CONSTRAINT marketplace_media_bucket_check
        CHECK (LENGTH(TRIM(storage_bucket)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_media_product
    ON public.marketplace_product_media(product_id);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_media_variant
    ON public.marketplace_product_media(variant_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_marketplace_product_primary_media
    ON public.marketplace_product_media(product_id)
    WHERE is_primary = TRUE;


-- ============================================================
-- 9. PRODUCT REGIONAL AVAILABILITY
-- Availability can differ by country, state and city.
-- Location codes are validated by backend functions against
-- the country and location tables created in migration 004.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.marketplace_product_availability (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    product_id UUID NOT NULL
        REFERENCES public.marketplace_products(id)
        ON DELETE RESTRICT,

    offer_id UUID
        REFERENCES public.supplier_product_offers(id)
        ON DELETE RESTRICT,

    country_code CHAR(2) NOT NULL,

    state_code TEXT,

    city_code TEXT,

    availability_status TEXT NOT NULL DEFAULT 'available'
        CHECK (
            availability_status IN (
                'available',
                'limited',
                'unavailable',
                'preorder',
                'coming_soon'
            )
        ),

    delivery_supported BOOLEAN NOT NULL DEFAULT TRUE,

    collection_supported BOOLEAN NOT NULL DEFAULT FALSE,

    gift_order_supported BOOLEAN NOT NULL DEFAULT TRUE,

    minimum_delivery_days INTEGER
        CHECK (
            minimum_delivery_days IS NULL
            OR minimum_delivery_days >= 0
        ),

    maximum_delivery_days INTEGER
        CHECK (
            maximum_delivery_days IS NULL
            OR maximum_delivery_days >= 0
        ),

    available_from TIMESTAMPTZ,

    available_until TIMESTAMPTZ,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT product_availability_delivery_days_check
        CHECK (
            minimum_delivery_days IS NULL
            OR maximum_delivery_days IS NULL
            OR maximum_delivery_days >= minimum_delivery_days
        ),

    CONSTRAINT product_availability_dates_check
        CHECK (
            available_until IS NULL
            OR available_from IS NULL
            OR available_until > available_from
        )
);

CREATE INDEX IF NOT EXISTS idx_product_availability_product
    ON public.marketplace_product_availability(product_id);

CREATE INDEX IF NOT EXISTS idx_product_availability_offer
    ON public.marketplace_product_availability(offer_id);

CREATE INDEX IF NOT EXISTS idx_product_availability_location
    ON public.marketplace_product_availability(
        country_code,
        state_code,
        city_code
    );

CREATE INDEX IF NOT EXISTS idx_product_availability_active
    ON public.marketplace_product_availability(is_active);


-- ============================================================
-- 10. SUPPLIER PRICE HISTORY
-- Maintains an auditable record of supplier price changes.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.supplier_product_price_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    offer_id UUID NOT NULL
        REFERENCES public.supplier_product_offers(id)
        ON DELETE RESTRICT,

    previous_price_minor BIGINT
        CHECK (
            previous_price_minor IS NULL
            OR previous_price_minor >= 0
        ),

    new_price_minor BIGINT NOT NULL
        CHECK (new_price_minor >= 0),

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code),

    change_reason TEXT,

    changed_by UUID
        REFERENCES auth.users(id) ON DELETE SET NULL,

    effective_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supplier_price_history_offer
    ON public.supplier_product_price_history(offer_id, effective_at DESC);


-- ============================================================
-- 11. UPDATED_AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS set_marketplace_categories_updated_at
    ON public.marketplace_categories;

CREATE TRIGGER set_marketplace_categories_updated_at
BEFORE UPDATE ON public.marketplace_categories
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_suppliers_updated_at
    ON public.suppliers;

CREATE TRIGGER set_suppliers_updated_at
BEFORE UPDATE ON public.suppliers
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_supplier_members_updated_at
    ON public.supplier_members;

CREATE TRIGGER set_supplier_members_updated_at
BEFORE UPDATE ON public.supplier_members
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_marketplace_products_updated_at
    ON public.marketplace_products;

CREATE TRIGGER set_marketplace_products_updated_at
BEFORE UPDATE ON public.marketplace_products
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_marketplace_variants_updated_at
    ON public.marketplace_product_variants;

CREATE TRIGGER set_marketplace_variants_updated_at
BEFORE UPDATE ON public.marketplace_product_variants
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_supplier_offers_updated_at
    ON public.supplier_product_offers;

CREATE TRIGGER set_supplier_offers_updated_at
BEFORE UPDATE ON public.supplier_product_offers
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_supplier_submissions_updated_at
    ON public.supplier_product_submissions;

CREATE TRIGGER set_supplier_submissions_updated_at
BEFORE UPDATE ON public.supplier_product_submissions
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS set_product_availability_updated_at
    ON public.marketplace_product_availability;

CREATE TRIGGER set_product_availability_updated_at
BEFORE UPDATE ON public.marketplace_product_availability
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 12. ROW LEVEL SECURITY
-- Sensitive supplier and catalogue operations are mediated
-- by trusted backend functions.
-- ============================================================

ALTER TABLE public.marketplace_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_product_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_product_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_product_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_product_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_product_price_history ENABLE ROW LEVEL SECURITY;


-- Revoke direct client privileges.

REVOKE ALL ON TABLE public.marketplace_categories
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.suppliers
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.supplier_members
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.marketplace_products
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.marketplace_product_variants
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.supplier_product_offers
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.supplier_product_submissions
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.marketplace_product_media
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.marketplace_product_availability
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.supplier_product_price_history
    FROM PUBLIC, anon, authenticated;


-- Backend service access.

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.marketplace_categories
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.suppliers
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.supplier_members
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.marketplace_products
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.marketplace_product_variants
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.supplier_product_offers
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.supplier_product_submissions
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.marketplace_product_media
    TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.marketplace_product_availability
    TO service_role;

GRANT SELECT, INSERT
    ON TABLE public.supplier_product_price_history
    TO service_role;


-- ============================================================
-- 13. TABLE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.marketplace_categories IS
'Rewario product marketplace categories and category hierarchy.';

COMMENT ON TABLE public.suppliers IS
'Approved and prospective product suppliers. Supplier status does not grant merchant redemption privileges.';

COMMENT ON TABLE public.supplier_members IS
'User accounts authorised to manage a supplier relationship and its product catalogue.';

COMMENT ON TABLE public.marketplace_products IS
'Rewario-controlled canonical marketplace product catalogue.';

COMMENT ON TABLE public.marketplace_product_variants IS
'Selectable product variants including size, colour, model and other product attributes.';

COMMENT ON TABLE public.supplier_product_offers IS
'Individual supplier offers, prices, stock and procurement terms for catalogue products.';

COMMENT ON TABLE public.supplier_product_submissions IS
'New product proposals submitted by suppliers for Rewario review.';

COMMENT ON TABLE public.marketplace_product_media IS
'Product image and video metadata referencing object storage locations.';

COMMENT ON TABLE public.marketplace_product_availability IS
'Country, state and city level product availability and delivery support.';

COMMENT ON TABLE public.supplier_product_price_history IS
'Auditable history of supplier offer price changes.';


-- ============================================================
-- END OF MIGRATION 012
-- ============================================================

