-- Rewario Stage 9.5.122: public merchant stores and customer-facing product listings.
-- Merchant redemption/retail relationships are separate from private supplier procurement.
BEGIN;

CREATE TABLE IF NOT EXISTS public.marketplace_merchants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_reference TEXT NOT NULL UNIQUE,
  legal_business_name TEXT NOT NULL CHECK (length(trim(legal_business_name)) BETWEEN 2 AND 200),
  public_display_name TEXT NOT NULL CHECK (length(trim(public_display_name)) BETWEEN 2 AND 120),
  public_description TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending','under_review','verified','rejected','suspended')),
  agreement_status TEXT NOT NULL DEFAULT 'not_signed'
    CHECK (agreement_status IN ('not_signed','pending','signed','expired','terminated')),
  merchant_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (merchant_status IN ('pending','active','inactive','suspended','terminated')),
  public_website_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  store_reference TEXT NOT NULL,
  store_name TEXT NOT NULL CHECK (length(trim(store_name)) BETWEEN 2 AND 160),
  address_line_1 TEXT NOT NULL CHECK (length(trim(address_line_1)) BETWEEN 4 AND 250),
  address_line_2 TEXT,
  city_id UUID NOT NULL REFERENCES public.cities(id) ON DELETE RESTRICT,
  postal_code TEXT,
  public_phone TEXT,
  store_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (store_status IN ('pending','active','inactive','suspended','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, store_reference)
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_product_variant_id_product_unique_idx
  ON public.marketplace_product_variants(id, product_id);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_product_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES public.marketplace_products(id) ON DELETE RESTRICT,
  variant_id UUID REFERENCES public.marketplace_product_variants(id) ON DELETE RESTRICT,
  listing_reference TEXT NOT NULL UNIQUE,
  CONSTRAINT marketplace_merchant_listing_variant_product_fk
    FOREIGN KEY (variant_id, product_id)
    REFERENCES public.marketplace_product_variants(id, product_id)
    ON DELETE RESTRICT,
  retail_price_minor BIGINT NOT NULL CHECK (retail_price_minor BETWEEN 0 AND 9007199254740991),
  currency_code CHAR(3) NOT NULL REFERENCES public.currencies(currency_code),
  availability_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (availability_status IN ('available','limited','out_of_stock','preorder','made_to_order','unknown')),
  fulfilment_modes TEXT[] NOT NULL DEFAULT ARRAY['delivery']::TEXT[]
    CHECK (cardinality(fulfilment_modes) > 0 AND fulfilment_modes <@ ARRAY['delivery','collection']::TEXT[]),
  gift_order_supported BOOLEAN NOT NULL DEFAULT FALSE,
  listing_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (listing_status IN ('draft','under_review','published','rejected','suspended','archived')),
  price_checked_at TIMESTAMPTZ,
  availability_checked_at TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT merchant_listing_validity_check CHECK (valid_until IS NULL OR price_checked_at IS NULL OR valid_until > price_checked_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_product_listing_unique_idx
  ON public.marketplace_merchant_product_listings(store_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS marketplace_merchant_store_city_idx
  ON public.marketplace_merchant_stores(city_id, store_status);
CREATE INDEX IF NOT EXISTS marketplace_merchant_listing_product_idx
  ON public.marketplace_merchant_product_listings(product_id, listing_status, availability_status);
CREATE INDEX IF NOT EXISTS marketplace_merchant_listing_store_idx
  ON public.marketplace_merchant_product_listings(store_id, listing_status);

DROP TRIGGER IF EXISTS marketplace_merchants_updated_at ON public.marketplace_merchants;
CREATE TRIGGER marketplace_merchants_updated_at BEFORE UPDATE ON public.marketplace_merchants
FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
DROP TRIGGER IF EXISTS marketplace_merchant_stores_updated_at ON public.marketplace_merchant_stores;
CREATE TRIGGER marketplace_merchant_stores_updated_at BEFORE UPDATE ON public.marketplace_merchant_stores
FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
DROP TRIGGER IF EXISTS marketplace_merchant_listings_updated_at ON public.marketplace_merchant_product_listings;
CREATE TRIGGER marketplace_merchant_listings_updated_at BEFORE UPDATE ON public.marketplace_merchant_product_listings
FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

ALTER TABLE public.marketplace_merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_product_listings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchants, public.marketplace_merchant_stores,
  public.marketplace_merchant_product_listings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.marketplace_merchants,
  public.marketplace_merchant_stores, public.marketplace_merchant_product_listings TO service_role;

COMMENT ON TABLE public.marketplace_merchants IS
'Verified retail/redemption merchants that customers may see. This is separate from private supplier/procurement relationships.';
COMMENT ON TABLE public.marketplace_merchant_stores IS
'Publicly presentable merchant store locations, controlled by Rewario and exposed only through a customer-safe availability endpoint.';
COMMENT ON TABLE public.marketplace_merchant_product_listings IS
'Merchant retail listings and indicative prices/availability for canonical Rewario products. Supplier identities, costs and supplier offers are not referenced.';

COMMIT;
