
-- ============================================================
-- REWARIO
-- STAGE 9.8.9
-- GIFT CARD DESIGN SYSTEM, PERSONALISATION AND BRANDING
--
-- Migration:
-- 009_gift_design_system.sql
--
-- Establishes:
-- 1. Reusable gift design categories
-- 2. Gift design templates
-- 3. Design asset management
-- 4. Design personalisation rules
-- 5. Multi-service design support
-- 6. Gift design snapshots
-- 7. Design publication and availability controls
--
-- DESIGN SYSTEM:
-- Designed for digital gifts, physical surprises,
-- Gift Circles and corporate gifting.
-- ============================================================


-- ============================================================
-- 1. GIFT DESIGN CATEGORIES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_design_categories (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    parent_category_id UUID
        REFERENCES public.gift_design_categories(id)
        ON DELETE RESTRICT,

    category_code TEXT NOT NULL UNIQUE,

    category_name TEXT NOT NULL,

    category_description TEXT,

    icon_name TEXT,

    display_order INTEGER NOT NULL DEFAULT 100,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT gift_design_category_code_valid
        CHECK (
            category_code ~ '^[a-z0-9_-]+$'
        ),

    CONSTRAINT gift_design_category_not_own_parent
        CHECK (
            parent_category_id IS NULL
            OR parent_category_id <> id
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_design_categories_parent
ON public.gift_design_categories (
    parent_category_id,
    display_order
);


CREATE INDEX IF NOT EXISTS
idx_gift_design_categories_active
ON public.gift_design_categories (
    is_active,
    display_order
);


CREATE TRIGGER set_gift_design_categories_updated_at
BEFORE UPDATE ON public.gift_design_categories
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.gift_design_categories IS
'Manageable categories for organising Rewario gift card designs by occasion, theme and gifting purpose.';


-- ============================================================
-- 2. SEED INITIAL GIFT DESIGN CATEGORIES
-- ============================================================

INSERT INTO public.gift_design_categories (
    category_code,
    category_name,
    category_description,
    display_order
)
VALUES

    (
        'birthday',
        'Birthday',
        'Gift card designs for birthday celebrations.',
        10
    ),

    (
        'wedding',
        'Wedding',
        'Gift card designs for weddings and marriage celebrations.',
        20
    ),

    (
        'anniversary',
        'Anniversary',
        'Gift card designs for anniversaries and relationship milestones.',
        30
    ),

    (
        'romance',
        'Romance',
        'Romantic and affectionate gift card designs.',
        40
    ),

    (
        'valentines-day',
        'Valentine''s Day',
        'Designs for Valentine''s Day gifting.',
        50
    ),

    (
        'mothers-day',
        'Mother''s Day',
        'Gift card designs celebrating mothers.',
        60
    ),

    (
        'fathers-day',
        'Father''s Day',
        'Gift card designs celebrating fathers.',
        70
    ),

    (
        'graduation',
        'Graduation',
        'Gift card designs for academic achievements.',
        80
    ),

    (
        'congratulations',
        'Congratulations',
        'Designs for achievements and special milestones.',
        90
    ),

    (
        'thank-you',
        'Thank You',
        'Gift card designs for expressing appreciation.',
        100
    ),

    (
        'get-well-soon',
        'Get Well Soon',
        'Thoughtful designs for encouragement and recovery.',
        110
    ),

    (
        'christmas',
        'Christmas',
        'Christmas and festive-season gift card designs.',
        120
    ),

    (
        'eid',
        'Eid',
        'Gift card designs for Eid celebrations.',
        130
    ),

    (
        'new-baby',
        'New Baby',
        'Designs celebrating childbirth and new arrivals.',
        140
    ),

    (
        'corporate',
        'Corporate Gifting',
        'Professional gift card designs for organisations.',
        150
    ),

    (
        'just-because',
        'Just Because',
        'Everyday thoughtful gifting without a specific occasion.',
        160
    ),

    (
        'custom',
        'Custom Occasions',
        'Flexible designs for personalised gifting occasions.',
        170
    )

ON CONFLICT (category_code)
DO NOTHING;


-- ============================================================
-- 3. GIFT CARD DESIGNS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_card_designs (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    category_id UUID
        REFERENCES public.gift_design_categories(id)
        ON DELETE SET NULL,

    design_code TEXT NOT NULL UNIQUE,

    design_name TEXT NOT NULL,

    design_description TEXT,

    design_type TEXT NOT NULL DEFAULT 'standard',

    -- Services that may use this design.
    supported_contexts TEXT[] NOT NULL DEFAULT ARRAY[
        'digital_gift'
    ]::TEXT[],

    -- Design version increases when the published
    -- visual template is materially changed.
    design_version INTEGER NOT NULL DEFAULT 1
        CHECK (design_version > 0),

    aspect_ratio TEXT NOT NULL DEFAULT 'portrait',

    -- Renderer configuration.
    -- Structured design data only.
    layout_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    theme_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    typography_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    decoration_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    -- Design preview asset stored in object storage.
    preview_bucket TEXT,

    preview_storage_path TEXT,

    is_premium BOOLEAN NOT NULL DEFAULT FALSE,

    premium_price_minor BIGINT
        CHECK (
            premium_price_minor IS NULL
            OR premium_price_minor >= 0
        ),

    currency_code CHAR(3)
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    is_featured BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    publication_status TEXT NOT NULL DEFAULT 'draft',

    available_from TIMESTAMPTZ,

    available_until TIMESTAMPTZ,

    display_order INTEGER NOT NULL DEFAULT 100,

    created_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    updated_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_design_type_valid
        CHECK (
            design_type IN (
                'standard',
                'premium',
                'animated',
                'corporate',
                'seasonal',
                'custom'
            )
        ),


    CONSTRAINT gift_design_aspect_ratio_valid
        CHECK (
            aspect_ratio IN (
                'portrait',
                'landscape',
                'square',
                'custom'
            )
        ),


    CONSTRAINT gift_design_publication_valid
        CHECK (
            publication_status IN (
                'draft',
                'published',
                'archived'
            )
        ),


    CONSTRAINT gift_design_contexts_valid
        CHECK (
            CARDINALITY(supported_contexts) > 0
            AND supported_contexts <@ ARRAY[
                'digital_gift',
                'physical_surprise',
                'gift_circle',
                'corporate_gift'
            ]::TEXT[]
        ),


    CONSTRAINT gift_design_config_objects_valid
        CHECK (
            JSONB_TYPEOF(layout_config) = 'object'
            AND JSONB_TYPEOF(theme_config) = 'object'
            AND JSONB_TYPEOF(typography_config) = 'object'
            AND JSONB_TYPEOF(decoration_config) = 'object'
        ),


    CONSTRAINT gift_design_availability_valid
        CHECK (
            available_until IS NULL
            OR available_from IS NULL
            OR available_until > available_from
        ),


    CONSTRAINT gift_design_premium_price_valid
        CHECK (
            (
                is_premium = FALSE
                AND premium_price_minor IS NULL
            )
            OR
            (
                is_premium = TRUE
            )
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_card_designs_category
ON public.gift_card_designs (
    category_id,
    display_order
);


CREATE INDEX IF NOT EXISTS
idx_gift_card_designs_publication
ON public.gift_card_designs (
    publication_status,
    is_active,
    display_order
);


CREATE INDEX IF NOT EXISTS
idx_gift_card_designs_featured
ON public.gift_card_designs (
    is_featured,
    display_order
)
WHERE is_featured = TRUE;


CREATE INDEX IF NOT EXISTS
idx_gift_card_designs_contexts
ON public.gift_card_designs
USING GIN (supported_contexts);


CREATE TRIGGER set_gift_card_designs_updated_at
BEFORE UPDATE ON public.gift_card_designs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.gift_card_designs IS
'Reusable Rewario design templates supporting digital gifts, physical surprises, Gift Circles and corporate gifting.';


COMMENT ON COLUMN public.gift_card_designs.layout_config IS
'Structured renderer layout configuration. Arbitrary executable HTML and JavaScript must never be accepted as design configuration.';


COMMENT ON COLUMN public.gift_card_designs.theme_config IS
'Structured visual theme tokens including colours, backgrounds and design styling.';


COMMENT ON COLUMN public.gift_card_designs.supported_contexts IS
'Gifting services permitted to use this design.';


-- ============================================================
-- 4. GIFT DESIGN ASSETS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_design_assets (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    design_id UUID NOT NULL
        REFERENCES public.gift_card_designs(id)
        ON DELETE RESTRICT,

    asset_role TEXT NOT NULL,

    asset_name TEXT NOT NULL,

    storage_bucket TEXT NOT NULL,

    storage_path TEXT NOT NULL,

    mime_type TEXT NOT NULL,

    file_size_bytes BIGINT,

    width_pixels INTEGER,

    height_pixels INTEGER,

    display_order INTEGER NOT NULL DEFAULT 100,

    is_required BOOLEAN NOT NULL DEFAULT FALSE,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_design_asset_role_valid
        CHECK (
            asset_role IN (
                'background',
                'foreground',
                'decoration',
                'illustration',
                'logo',
                'border',
                'preview',
                'font',
                'other'
            )
        ),


    CONSTRAINT gift_design_asset_size_valid
        CHECK (
            file_size_bytes IS NULL
            OR file_size_bytes >= 0
        ),


    CONSTRAINT gift_design_asset_dimensions_valid
        CHECK (
            (
                width_pixels IS NULL
                OR width_pixels > 0
            )
            AND
            (
                height_pixels IS NULL
                OR height_pixels > 0
            )
        ),


    CONSTRAINT gift_design_asset_storage_path_valid
        CHECK (
            CHAR_LENGTH(storage_bucket) > 0
            AND CHAR_LENGTH(storage_path) > 0
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_design_assets_design
ON public.gift_design_assets (
    design_id,
    display_order
);


CREATE INDEX IF NOT EXISTS
idx_gift_design_assets_active
ON public.gift_design_assets (
    design_id,
    is_active
);


CREATE TRIGGER set_gift_design_assets_updated_at
BEFORE UPDATE ON public.gift_design_assets
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.gift_design_assets IS
'Metadata for reusable design assets stored in Supabase Storage or compatible object storage.';


COMMENT ON COLUMN public.gift_design_assets.storage_path IS
'Object storage path only. Do not store permanent public or signed URLs as the storage identity.';


-- ============================================================
-- 5. DESIGN PERSONALISATION RULES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_design_personalisation_rules (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    design_id UUID NOT NULL
        REFERENCES public.gift_card_designs(id)
        ON DELETE RESTRICT,

    field_key TEXT NOT NULL,

    field_label TEXT NOT NULL,

    field_type TEXT NOT NULL,

    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    is_required BOOLEAN NOT NULL DEFAULT FALSE,

    is_editable BOOLEAN NOT NULL DEFAULT TRUE,

    default_value JSONB,

    validation_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    display_order INTEGER NOT NULL DEFAULT 100,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_personalisation_field_unique
        UNIQUE (
            design_id,
            field_key
        ),


    CONSTRAINT gift_personalisation_field_key_valid
        CHECK (
            field_key ~ '^[a-z0-9_]+$'
        ),


    CONSTRAINT gift_personalisation_field_type_valid
        CHECK (
            field_type IN (
                'text',
                'textarea',
                'colour',
                'image',
                'logo',
                'font',
                'toggle',
                'select',
                'multiselect'
            )
        ),


    CONSTRAINT gift_personalisation_validation_object_valid
        CHECK (
            JSONB_TYPEOF(validation_config) = 'object'
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_personalisation_rules_design
ON public.gift_design_personalisation_rules (
    design_id,
    display_order
);


CREATE TRIGGER set_gift_personalisation_rules_updated_at
BEFORE UPDATE ON public.gift_design_personalisation_rules
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.gift_design_personalisation_rules IS
'Defines which visual and text elements a sender can customise for each gift design.';


-- ============================================================
-- 6. CONNECT DESIGNS TO DIGITAL GIFTS
-- ============================================================

ALTER TABLE public.digital_gifts

ADD COLUMN IF NOT EXISTS design_id UUID,

ADD COLUMN IF NOT EXISTS design_version INTEGER,

ADD COLUMN IF NOT EXISTS design_snapshot JSONB
    NOT NULL DEFAULT '{}'::JSONB,

ADD COLUMN IF NOT EXISTS personalisation_snapshot JSONB
    NOT NULL DEFAULT '{}'::JSONB,

ADD COLUMN IF NOT EXISTS design_selected_at TIMESTAMPTZ;


ALTER TABLE public.digital_gifts

ADD CONSTRAINT digital_gift_design_fk
FOREIGN KEY (design_id)
REFERENCES public.gift_card_designs(id)
ON DELETE RESTRICT;


ALTER TABLE public.digital_gifts

ADD CONSTRAINT digital_gift_design_version_valid
CHECK (
    design_version IS NULL
    OR design_version > 0
);


ALTER TABLE public.digital_gifts

ADD CONSTRAINT digital_gift_design_snapshot_valid
CHECK (
    JSONB_TYPEOF(design_snapshot) = 'object'
    AND JSONB_TYPEOF(personalisation_snapshot) = 'object'
);


CREATE INDEX IF NOT EXISTS
idx_digital_gifts_design
ON public.digital_gifts (
    design_id,
    created_at DESC
)
WHERE design_id IS NOT NULL;


COMMENT ON COLUMN public.digital_gifts.design_id IS
'Selected reusable gift design template.';


COMMENT ON COLUMN public.digital_gifts.design_version IS
'Version of the selected design at the time the gift was configured.';


COMMENT ON COLUMN public.digital_gifts.design_snapshot IS
'Frozen design configuration for the specific gift. Existing gifts must not change when the original template is updated.';


COMMENT ON COLUMN public.digital_gifts.personalisation_snapshot IS
'Frozen sender customisation values for the specific gift.';


-- ============================================================
-- 7. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.gift_design_categories
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_card_designs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_design_assets
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_design_personalisation_rules
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 8. REMOVE DEFAULT ACCESS
-- ============================================================

REVOKE ALL ON TABLE public.gift_design_categories
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_card_designs
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_design_assets
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_design_personalisation_rules
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 9. PUBLIC CATALOGUE READ ACCESS
-- ============================================================

GRANT SELECT
ON TABLE public.gift_design_categories
TO anon, authenticated;


GRANT SELECT
ON TABLE public.gift_card_designs
TO anon, authenticated;


GRANT SELECT
ON TABLE public.gift_design_assets
TO anon, authenticated;


GRANT SELECT
ON TABLE public.gift_design_personalisation_rules
TO anon, authenticated;


CREATE POLICY gift_design_categories_read_active
ON public.gift_design_categories
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
);


CREATE POLICY gift_card_designs_read_published
ON public.gift_card_designs
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
    AND publication_status = 'published'
    AND (
        available_from IS NULL
        OR available_from <= NOW()
    )
    AND (
        available_until IS NULL
        OR available_until > NOW()
    )
);


CREATE POLICY gift_design_assets_read_active
ON public.gift_design_assets
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
    AND EXISTS (
        SELECT 1
        FROM public.gift_card_designs AS design
        WHERE design.id = gift_design_assets.design_id
          AND design.is_active = TRUE
          AND design.publication_status = 'published'
    )
);


CREATE POLICY gift_design_personalisation_read_enabled
ON public.gift_design_personalisation_rules
FOR SELECT
TO anon, authenticated
USING (
    is_enabled = TRUE
    AND EXISTS (
        SELECT 1
        FROM public.gift_card_designs AS design
        WHERE design.id = gift_design_personalisation_rules.design_id
          AND design.is_active = TRUE
          AND design.publication_status = 'published'
    )
);


-- ============================================================
-- 10. TRUSTED BACKEND MANAGEMENT ACCESS
-- ============================================================

GRANT SELECT, INSERT, UPDATE
ON TABLE public.gift_design_categories
TO service_role;


GRANT SELECT, INSERT, UPDATE
ON TABLE public.gift_card_designs
TO service_role;


GRANT SELECT, INSERT, UPDATE
ON TABLE public.gift_design_assets
TO service_role;


GRANT SELECT, INSERT, UPDATE
ON TABLE public.gift_design_personalisation_rules
TO service_role;


-- ============================================================
-- 11. DIGITAL GIFT DESIGN ACCESS
-- ============================================================

-- Design selection and personalisation are performed
-- through authenticated and authorised backend functions.
--
-- Customers cannot directly change design snapshots
-- after gift creation.
--
-- Existing gift design snapshots must be preserved.
--
-- Administrative design management must be permission-
-- checked and recorded in the administrative audit system.


-- ============================================================
-- 12. DESIGN SYSTEM SECURITY NOTES
-- ============================================================

-- 1. Never execute arbitrary HTML, CSS or JavaScript
--    retrieved from the database.
--
-- 2. Render designs using an approved frontend renderer
--    and structured configuration.
--
-- 3. Validate all sender personalisation against the
--    design's permitted personalisation rules.
--
-- 4. Validate uploaded logos and images before use.
--
-- 5. Store image and font files in object storage.
--
-- 6. Do not store binary image or video files in PostgreSQL.
--
-- 7. Existing gifts must preserve their design snapshots.
--
-- 8. Design publication and administration must be
--    restricted to authorised Rewario staff.
--
-- 9. Premium design charges must be calculated and
--    verified by the backend, not trusted from the browser.
--
-- 10. Physical card printing must use an approved print
--     renderer and print-ready output specifications.


-- ============================================================
-- END OF STAGE 9.8.9
-- ============================================================

