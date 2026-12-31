-- Route-aware digital gift drafts created atomically from a server quote.
BEGIN;

ALTER TABLE public.digital_gift_composition_quotes
  ADD COLUMN IF NOT EXISTS quote_id TEXT,
  ADD COLUMN IF NOT EXISTS gift_id UUID REFERENCES public.digital_gifts(id) ON DELETE RESTRICT;

UPDATE public.digital_gift_composition_quotes
SET quote_id = quote_snapshot ->> 'quote_id'
WHERE quote_id IS NULL;

ALTER TABLE public.digital_gift_composition_quotes
  ALTER COLUMN quote_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS digital_gift_composition_quotes_public_id_uidx
  ON public.digital_gift_composition_quotes(quote_id);

CREATE UNIQUE INDEX IF NOT EXISTS digital_gift_composition_quotes_gift_uidx
  ON public.digital_gift_composition_quotes(gift_id)
  WHERE gift_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.digital_gift_compositions (
  gift_id UUID PRIMARY KEY REFERENCES public.digital_gifts(id) ON DELETE RESTRICT,
  quote_record_id UUID NOT NULL UNIQUE
    REFERENCES public.digital_gift_composition_quotes(id) ON DELETE RESTRICT,
  quote_id TEXT NOT NULL UNIQUE,
  route TEXT NOT NULL CHECK (route IN ('rewario_credits','merchant_product','electronic_service')),
  composition_snapshot JSONB NOT NULL CHECK (jsonb_typeof(composition_snapshot) = 'object'),
  quote_snapshot JSONB NOT NULL CHECK (jsonb_typeof(quote_snapshot) = 'object'),
  purchase_total_minor BIGINT NOT NULL CHECK (purchase_total_minor > 0),
  credits_value_minor BIGINT CHECK (credits_value_minor IS NULL OR credits_value_minor > 0),
  merchant_listing_id UUID REFERENCES public.marketplace_merchant_product_listings(id) ON DELETE RESTRICT,
  merchant_store_id UUID REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  recipient_city_id UUID REFERENCES public.cities(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT digital_gift_composition_route_fields_valid CHECK (
    (route = 'rewario_credits'
      AND credits_value_minor IS NOT NULL
      AND merchant_listing_id IS NULL
      AND merchant_store_id IS NULL
      AND recipient_city_id IS NULL)
    OR
    (route = 'merchant_product'
      AND credits_value_minor IS NULL
      AND merchant_listing_id IS NOT NULL
      AND merchant_store_id IS NOT NULL
      AND recipient_city_id IS NOT NULL)
    OR
    (route = 'electronic_service'
      AND credits_value_minor IS NULL
      AND merchant_listing_id IS NULL
      AND merchant_store_id IS NULL
      AND recipient_city_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS digital_gift_compositions_route_created_idx
  ON public.digital_gift_compositions(route, created_at DESC);

ALTER TABLE public.digital_gift_compositions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_compositions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_compositions TO service_role;

COMMENT ON TABLE public.digital_gift_compositions IS
'Immutable route and server-quote snapshot for a digital gift. purchase_total_minor is the checkout amount; credits_value_minor is populated only for the Rewario Credits route.';

CREATE OR REPLACE FUNCTION public.create_digital_gift_draft_from_quote(
  p_quote_id TEXT,
  p_sender_user_id UUID,
  p_gift_reference TEXT,
  p_reveal_pin_hash TEXT,
  p_redemption_secret_hash TEXT,
  p_sender_message TEXT,
  p_recipient_name TEXT,
  p_recipient_email TEXT,
  p_recipient_whatsapp_phone TEXT,
  p_recipient_sms_phone TEXT,
  p_sender_display_mode TEXT,
  p_sender_display_name TEXT,
  p_company_name TEXT,
  p_company_logo_url TEXT,
  p_scheduled_delivery_at TIMESTAMPTZ,
  p_design_id UUID,
  p_design_version INTEGER,
  p_design_snapshot JSONB,
  p_personalisation_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_quote public.digital_gift_composition_quotes%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_country_id UUID;
  v_currency_code TEXT;
  v_currency_exponent SMALLINT;
  v_route TEXT;
  v_total BIGINT;
  v_credits BIGINT;
  v_listing_id UUID;
  v_store_id UUID;
  v_city_id UUID;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_city public.cities%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;

  IF p_quote_id IS NULL OR p_quote_id !~ '^quote_[A-Za-z0-9_-]{16,80}$'
     OR p_sender_user_id IS NULL
     OR p_gift_reference IS NULL OR p_gift_reference !~ '^RW[A-F0-9]{30}$'
     OR p_reveal_pin_hash IS NULL OR p_reveal_pin_hash !~ '^[a-f0-9]{64}$'
     OR p_redemption_secret_hash IS NULL OR p_redemption_secret_hash !~ '^[a-f0-9]{64}$'
     OR p_sender_message IS NULL OR pg_catalog.length(pg_catalog.btrim(p_sender_message)) NOT BETWEEN 1 AND 10000
     OR p_sender_display_mode NOT IN ('named','anonymous','company')
     OR (p_sender_display_mode = 'company' AND NULLIF(pg_catalog.btrim(p_company_name),'') IS NULL)
     OR (p_sender_display_mode <> 'company' AND (p_company_name IS NOT NULL OR p_company_logo_url IS NOT NULL))
     OR (p_sender_display_mode = 'anonymous' AND p_sender_display_name IS NOT NULL)
     OR p_design_snapshot IS NULL OR pg_catalog.jsonb_typeof(p_design_snapshot) <> 'object'
     OR p_personalisation_snapshot IS NULL OR pg_catalog.jsonb_typeof(p_personalisation_snapshot) <> 'object'
  THEN
    RAISE EXCEPTION 'Digital gift draft details are invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_quote
  FROM public.digital_gift_composition_quotes q
  WHERE q.quote_id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND OR v_quote.user_id <> p_sender_user_id THEN
    RAISE EXCEPTION 'Digital gift quote was not found for this sender.' USING ERRCODE = 'P0002';
  END IF;

  IF v_quote.consumed_at IS NOT NULL THEN
    IF v_quote.gift_id IS NULL THEN
      RAISE EXCEPTION 'Digital gift quote has already been consumed.' USING ERRCODE = '23505';
    END IF;
    SELECT * INTO v_gift FROM public.digital_gifts g
    WHERE g.id = v_quote.gift_id AND g.sender_user_id = p_sender_user_id;
    IF NOT FOUND OR v_gift.gift_reference <> p_gift_reference THEN
      RAISE EXCEPTION 'Digital gift quote has already been used.' USING ERRCODE = '23505';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'gift_id', v_gift.id,
      'gift_reference', v_gift.gift_reference,
      'status', v_gift.status,
      'original_value_minor', v_gift.original_value_minor,
      'currency_code', pg_catalog.btrim(v_gift.currency_code),
      'created_at', v_gift.created_at,
      'route', v_quote.route,
      'replayed', TRUE
    );
  END IF;

  IF v_quote.expires_at <= pg_catalog.clock_timestamp()
     OR v_quote.quote_snapshot ->> 'quote_id' IS DISTINCT FROM p_quote_id
     OR v_quote.currency_code <> 'NGN'
     OR v_quote.subtotal_minor <= 0
     OR v_quote.total_minor <> v_quote.subtotal_minor + v_quote.fees_minor
     OR v_quote.total_minor <= 0
  THEN
    RAISE EXCEPTION 'Digital gift quote is expired or inconsistent.' USING ERRCODE = '22023';
  END IF;

  IF v_quote.fees_minor <> 0 THEN
    RAISE EXCEPTION 'Fee-bearing quotes require the fee-aware payment workflow.' USING ERRCODE = '55000';
  END IF;

  v_route := v_quote.route;
  v_total := v_quote.total_minor;

  IF v_route = 'rewario_credits' THEN
    v_credits := v_quote.subtotal_minor;
    IF v_quote.composition #>> '{route,route}' <> 'rewario_credits' THEN
      RAISE EXCEPTION 'Credits quote composition is inconsistent.' USING ERRCODE = '22023';
    END IF;
  ELSIF v_route = 'merchant_product' THEN
    IF v_quote.composition #>> '{route,route}' <> 'merchant_product' THEN
      RAISE EXCEPTION 'Merchant quote composition is inconsistent.' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_listing_id := (v_quote.composition #>> '{route,listing_id}')::UUID;
      v_store_id := (v_quote.composition #>> '{route,store_id}')::UUID;
      v_city_id := (v_quote.composition #>> '{route,recipient_city_id}')::UUID;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Merchant quote identifiers are invalid.' USING ERRCODE = '22023';
    END;

    SELECT * INTO v_listing
    FROM public.marketplace_merchant_product_listings l
    WHERE l.id = v_listing_id AND l.store_id = v_store_id
    FOR SHARE;
    IF NOT FOUND OR v_listing.listing_status <> 'published'
       OR v_listing.availability_status <> 'available'
       OR v_listing.currency_code <> 'NGN'
       OR v_listing.gift_order_supported IS DISTINCT FROM TRUE
       OR NOT (v_listing.fulfilment_modes @> ARRAY['collection']::TEXT[])
       OR v_listing.retail_price_minor <> v_quote.subtotal_minor
       OR v_listing.price_checked_at IS NULL
       OR v_listing.price_checked_at < pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
       OR v_listing.availability_checked_at IS NULL
       OR v_listing.availability_checked_at < pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
       OR v_listing.valid_until IS NULL
       OR v_listing.valid_until <= pg_catalog.clock_timestamp()
    THEN
      RAISE EXCEPTION 'Merchant listing changed or is no longer available.' USING ERRCODE = '55000';
    END IF;

    SELECT * INTO v_store
    FROM public.marketplace_merchant_stores s
    WHERE s.id = v_store_id AND s.city_id = v_city_id AND s.store_status = 'active'
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Merchant collection store is no longer active in the selected city.' USING ERRCODE = '55000';
    END IF;

    SELECT * INTO v_city
    FROM public.cities c
    WHERE c.id = v_city_id AND c.is_active = TRUE
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Recipient city is not active.' USING ERRCODE = '55000';
    END IF;

    SELECT * INTO v_product
    FROM public.marketplace_products p
    WHERE p.id = v_listing.product_id
      AND p.product_status = 'published'
      AND p.is_gift_eligible = TRUE
      AND p.is_marketplace_eligible = TRUE
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Merchant product is no longer approved for Rewario gifting.' USING ERRCODE = '55000';
    END IF;

    SELECT * INTO v_merchant
    FROM public.marketplace_merchants m
    WHERE m.id = v_store.merchant_id
      AND m.merchant_status = 'active'
      AND m.verification_status = 'verified'
      AND m.agreement_status = 'signed'
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Merchant is no longer approved for Rewario gifting.' USING ERRCODE = '55000';
    END IF;
  ELSIF v_route = 'electronic_service' THEN
    RAISE EXCEPTION 'Electronic service quote is not enabled for gift draft creation.' USING ERRCODE = '55000';
  ELSE
    RAISE EXCEPTION 'Unsupported digital gift route.' USING ERRCODE = '22023';
  END IF;

  SELECT c.id, c.currency_code, cu.minor_unit_exponent
    INTO v_country_id, v_currency_code, v_currency_exponent
  FROM public.countries c
  JOIN public.currencies cu ON cu.currency_code = c.currency_code
  WHERE c.iso2 = 'NG' AND c.is_active = TRUE
    AND cu.currency_code = 'NGN' AND cu.is_active = TRUE;

  IF NOT FOUND OR v_currency_exponent <> 2 THEN
    RAISE EXCEPTION 'Nigeria and NGN configuration is unavailable.' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.digital_gifts (
    sender_user_id, country_id, currency_code, currency_exponent,
    gift_reference, original_value_minor, remaining_value_minor,
    reveal_pin_hash, redemption_secret_hash, sender_message,
    recipient_name, recipient_email, recipient_whatsapp_phone,
    recipient_sms_phone, sender_display_mode, sender_display_name,
    company_name, company_logo_url, scheduled_delivery_at,
    design_id, design_version, design_snapshot, personalisation_snapshot,
    design_selected_at, status
  ) VALUES (
    p_sender_user_id, v_country_id, v_currency_code, v_currency_exponent,
    p_gift_reference, v_total, 0,
    p_reveal_pin_hash, p_redemption_secret_hash, pg_catalog.btrim(p_sender_message),
    NULLIF(pg_catalog.btrim(p_recipient_name), ''),
    NULLIF(pg_catalog.lower(pg_catalog.btrim(p_recipient_email)), ''),
    NULLIF(pg_catalog.btrim(p_recipient_whatsapp_phone), ''),
    NULLIF(pg_catalog.btrim(p_recipient_sms_phone), ''),
    p_sender_display_mode, NULLIF(pg_catalog.btrim(p_sender_display_name), ''),
    NULLIF(pg_catalog.btrim(p_company_name), ''), p_company_logo_url,
    p_scheduled_delivery_at, p_design_id, p_design_version,
    p_design_snapshot, p_personalisation_snapshot,
    CASE WHEN p_design_snapshot <> '{}'::jsonb THEN pg_catalog.clock_timestamp() ELSE NULL END,
    'draft'
  ) RETURNING * INTO v_gift;

  INSERT INTO public.digital_gift_compositions (
    gift_id, quote_record_id, quote_id, route, composition_snapshot,
    quote_snapshot, purchase_total_minor, credits_value_minor,
    merchant_listing_id, merchant_store_id, recipient_city_id
  ) VALUES (
    v_gift.id, v_quote.id, v_quote.quote_id, v_route,
    v_quote.composition, v_quote.quote_snapshot, v_total, v_credits,
    v_listing_id, v_store_id, v_city_id
  );

  UPDATE public.digital_gift_composition_quotes
  SET consumed_at = pg_catalog.clock_timestamp(), gift_id = v_gift.id
  WHERE id = v_quote.id AND consumed_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Digital gift quote could not be consumed.' USING ERRCODE = '40001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'gift_id', v_gift.id,
    'gift_reference', v_gift.gift_reference,
    'status', v_gift.status,
    'original_value_minor', v_gift.original_value_minor,
    'currency_code', pg_catalog.btrim(v_gift.currency_code),
    'created_at', v_gift.created_at,
    'route', v_route,
    'purchase_total_minor', v_total,
    'credits_value_minor', v_credits,
    'replayed', FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_digital_gift_draft_from_quote(
  TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, INTEGER, JSONB, JSONB
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_digital_gift_draft_from_quote(
  TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
  TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, INTEGER, JSONB, JSONB
) TO service_role;


-- Until the dedicated merchant-product payment and collection activation path
-- is installed, the legacy value-gift payment reservation must accept only
-- legacy gifts and the Rewario Credits composition. This prevents a product
-- purchase total from being interpreted as gift Credits.
CREATE OR REPLACE FUNCTION public.reserve_digital_gift_payment(
  p_user_id UUID,
  p_gift_id UUID,
  p_provider_config_id UUID,
  p_payment_method TEXT,
  p_idempotency_key TEXT,
  p_customer_email TEXT
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_gift public.digital_gifts%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_config public.payment_provider_configs%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_reference TEXT;
BEGIN
  IF p_user_id IS NULL OR p_gift_id IS NULL
     OR p_payment_method IS NULL OR p_idempotency_key IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
     OR pg_catalog.length(p_idempotency_key) > 200
     OR p_customer_email IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_customer_email)) = 0
  THEN
    RAISE EXCEPTION 'Invalid gift payment reservation parameters';
  END IF;

  IF p_payment_method NOT IN ('card','bank_transfer','bank_account','ussd','mobile_money','wallet','other') THEN
    RAISE EXCEPTION 'Unsupported gift payment method';
  END IF;

  SELECT g.* INTO v_gift
  FROM public.digital_gifts AS g
  WHERE g.id = p_gift_id AND g.sender_user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gift draft was not found';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.digital_gift_compositions c
    WHERE c.gift_id = p_gift_id
      AND (
        c.route <> 'rewario_credits'
        OR c.purchase_total_minor <> v_gift.original_value_minor
        OR c.credits_value_minor IS DISTINCT FROM v_gift.original_value_minor
      )
  ) THEN
    RAISE EXCEPTION 'This digital gift route requires its dedicated checkout and fulfilment workflow.'
      USING ERRCODE = '55000';
  END IF;

  IF v_gift.currency_code <> 'NGN'
     OR v_gift.currency_exponent <> 2
     OR v_gift.original_value_minor <= 0
     OR v_gift.status NOT IN ('draft','payment_pending')
  THEN
    RAISE EXCEPTION 'Gift is not eligible for payment reservation';
  END IF;

  IF v_gift.payment_transaction_id IS NOT NULL THEN
    SELECT p.* INTO v_payment
    FROM public.payment_transactions AS p
    WHERE p.id = v_gift.payment_transaction_id
    FOR UPDATE;
  ELSE
    SELECT p.* INTO v_payment
    FROM public.payment_transactions AS p
    WHERE p.user_id = p_user_id
      AND p.related_entity_type = 'gift'
      AND p.related_entity_id = p_gift_id
      AND p.payment_purpose = 'gift_purchase'
      AND p.status IN ('created','pending','processing')
    ORDER BY p.created_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF FOUND THEN
    IF v_payment.user_id <> p_user_id
       OR v_payment.related_entity_type <> 'gift'
       OR v_payment.related_entity_id <> p_gift_id
       OR v_payment.payment_purpose <> 'gift_purchase'
       OR v_payment.amount_minor <> v_gift.original_value_minor
       OR v_payment.currency_code <> 'NGN'
       OR v_payment.currency_exponent <> 2
       OR v_payment.payment_method <> p_payment_method
       OR v_payment.provider_id IS NULL
       OR v_payment.provider_config_id IS NULL
       OR v_payment.status NOT IN ('created','pending','processing')
    THEN
      RAISE EXCEPTION 'An incompatible payment is already associated with this gift';
    END IF;

    IF v_payment.provider_reference IS NULL THEN
      UPDATE public.payment_transactions
      SET provider_reference = v_payment.merchant_reference
      WHERE id = v_payment.id AND provider_reference IS NULL
      RETURNING * INTO v_payment;
    END IF;

    IF v_payment.provider_reference IS DISTINCT FROM v_payment.merchant_reference THEN
      RAISE EXCEPTION 'The original payment reference is inconsistent';
    END IF;

    IF v_gift.payment_transaction_id IS NULL THEN
      UPDATE public.digital_gifts
      SET payment_transaction_id = v_payment.id, status = 'payment_pending'
      WHERE id = p_gift_id AND sender_user_id = p_user_id
        AND payment_transaction_id IS NULL AND status IN ('draft','payment_pending');
      IF NOT FOUND THEN RAISE EXCEPTION 'Gift payment link could not be recovered'; END IF;
    END IF;

    RETURN v_payment;
  END IF;

  IF v_gift.payment_transaction_id IS NOT NULL THEN
    RAISE EXCEPTION 'The linked gift payment could not be verified';
  END IF;

  IF p_provider_config_id IS NULL THEN
    RAISE EXCEPTION 'A provider configuration is required for a new payment';
  END IF;

  SELECT pc.* INTO v_config
  FROM public.payment_provider_configs AS pc
  WHERE pc.id = p_provider_config_id
    AND pc.country_id = v_gift.country_id
    AND pc.currency_code = v_gift.currency_code
    AND pc.payment_method = p_payment_method
    AND pc.is_enabled = TRUE AND pc.maintenance_mode = FALSE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected payment configuration is unavailable or incompatible';
  END IF;

  IF (v_config.minimum_amount_minor IS NOT NULL AND v_gift.original_value_minor < v_config.minimum_amount_minor)
     OR (v_config.maximum_amount_minor IS NOT NULL AND v_gift.original_value_minor > v_config.maximum_amount_minor)
  THEN
    RAISE EXCEPTION 'Gift amount is outside the provider limits';
  END IF;

  SELECT pp.* INTO v_provider
  FROM public.payment_providers AS pp
  WHERE pp.id = v_config.provider_id AND pp.is_active = TRUE
    AND pp.maintenance_mode = FALSE AND pp.supports_collections = TRUE
  FOR SHARE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Selected payment provider is unavailable'; END IF;

  v_reference := 'RWG-' || pg_catalog.upper(pg_catalog.substr(
    pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 24
  ));

  INSERT INTO public.payment_transactions (
    user_id, country_id, provider_id, provider_config_id,
    currency_code, currency_exponent, amount_minor,
    payment_method, payment_purpose, status,
    merchant_reference, provider_reference, idempotency_key,
    related_entity_type, related_entity_id, customer_email
  ) VALUES (
    p_user_id, v_gift.country_id, v_provider.id, v_config.id,
    'NGN', 2, v_gift.original_value_minor,
    p_payment_method, 'gift_purchase', 'created',
    v_reference, v_reference, p_idempotency_key,
    'gift', v_gift.id, pg_catalog.lower(pg_catalog.btrim(p_customer_email))
  ) RETURNING * INTO v_payment;

  UPDATE public.digital_gifts
  SET payment_transaction_id = v_payment.id, status = 'payment_pending'
  WHERE id = p_gift_id AND sender_user_id = p_user_id
    AND payment_transaction_id IS NULL AND status IN ('draft','payment_pending');

  IF NOT FOUND THEN RAISE EXCEPTION 'Gift could not be linked to its reserved payment'; END IF;
  RETURN v_payment;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_digital_gift_payment(UUID, UUID, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_digital_gift_payment(UUID, UUID, UUID, TEXT, TEXT, TEXT)
  TO service_role;


-- Defence in depth: a non-Credits composition cannot enter the legacy
-- value-gift lifecycle until its dedicated payment/collection activation path
-- is implemented. The reservation guard above blocks normal checkout; this
-- trigger also blocks alternate status-changing paths.
CREATE OR REPLACE FUNCTION private.guard_digital_gift_route_activation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN (
       'paid','activated','delivered','scheduled','opened',
       'partially_redeemed','redeemed'
     )
     AND EXISTS (
       SELECT 1 FROM public.digital_gift_compositions c
       WHERE c.gift_id = NEW.id AND c.route <> 'rewario_credits'
     )
  THEN
    RAISE EXCEPTION 'This digital gift route requires its dedicated payment and fulfilment workflow.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_digital_gift_route_activation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS guard_digital_gift_route_activation ON public.digital_gifts;
CREATE TRIGGER guard_digital_gift_route_activation
BEFORE UPDATE OF status ON public.digital_gifts
FOR EACH ROW
EXECUTE FUNCTION private.guard_digital_gift_route_activation();

COMMIT;
