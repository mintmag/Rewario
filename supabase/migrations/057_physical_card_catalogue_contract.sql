-- ============================================================
-- REWARIO
-- STAGE 9.5.88: CUSTOMER-SAFE PHYSICAL CARD CATALOGUE
-- Migration: 057_physical_card_catalogue_contract.sql
--
-- Adds explicit size tiers to the existing physical print
-- specification model and an explicit customer publication
-- switch to print options. No dimensions, prices or catalogue
-- entries are invented or seeded by this migration.
-- ============================================================

ALTER TABLE public.surprise_print_specifications
    ADD COLUMN IF NOT EXISTS size_tier text NOT NULL DEFAULT 'standard';

ALTER TABLE public.surprise_print_specifications
    DROP CONSTRAINT IF EXISTS surprise_print_specification_size_tier_check;

ALTER TABLE public.surprise_print_specifications
    ADD CONSTRAINT surprise_print_specification_size_tier_check
    CHECK (size_tier IN ('standard', 'large', 'giant', 'mega_giant'));

COMMENT ON COLUMN public.surprise_print_specifications.size_tier IS
'Customer-facing physical card size tier. Actual dimensions remain the authoritative configured card_width_mm/card_height_mm values.';

ALTER TABLE public.surprise_print_options
    ADD COLUMN IF NOT EXISTS is_customer_selectable boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.surprise_print_options.is_customer_selectable IS
'Explicit publication gate for the customer physical-card catalogue. False by default; an option must be deliberately enabled after production capability and pricing readiness checks.';

CREATE INDEX IF NOT EXISTS surprise_print_options_customer_catalogue_idx
ON public.surprise_print_options (
    country_code,
    currency_code,
    is_customer_selectable,
    is_active,
    display_order
);

-- Prevent direct table reads from exposing internal print/packaging
-- cost fields. The public catalogue is served through a narrow,
-- customer-safe Edge Function projection using server-side access.
REVOKE SELECT ON TABLE public.surprise_print_specifications
FROM anon, authenticated;

REVOKE SELECT ON TABLE public.surprise_print_options
FROM anon, authenticated;

REVOKE SELECT ON TABLE public.surprise_packaging_options
FROM anon, authenticated;

