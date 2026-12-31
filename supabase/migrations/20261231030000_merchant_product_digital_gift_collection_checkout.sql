-- Dedicated payment and collection-order foundation for merchant-product digital gifts.
-- Repository migration only. No production database is changed by this commit.
BEGIN;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id UUID NOT NULL UNIQUE REFERENCES public.digital_gifts(id) ON DELETE RESTRICT,
  payment_transaction_id UUID NOT NULL UNIQUE REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,
  quote_id TEXT NOT NULL REFERENCES public.digital_gift_composition_quotes(quote_id) ON DELETE RESTRICT,
  merchant_listing_id UUID NOT NULL REFERENCES public.marketplace_merchant_product_listings(id) ON DELETE RESTRICT,
  merchant_store_id UUID NOT NULL REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES public.marketplace_products(id) ON DELETE RESTRICT,
  variant_id UUID REFERENCES public.marketplace_product_variants(id) ON DELETE RESTRICT,
  recipient_city_id UUID NOT NULL REFERENCES public.cities(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity = 1),
  currency_code CHAR(3) NOT NULL CHECK (currency_code = 'NGN'),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor > 0),
  total_price_minor BIGINT NOT NULL CHECK (total_price_minor = unit_price_minor * quantity),
  status TEXT NOT NULL CHECK (status IN (
    'awaiting_merchant_confirmation',
    'merchant_attention_required',
    'confirmed',
    'ready_for_collection',
    'collected',
    'rejected',
    'cancelled',
    'refund_pending',
    'refunded'
  )),
  composition_snapshot JSONB NOT NULL CHECK (jsonb_typeof(composition_snapshot) = 'object'),
  quote_snapshot JSONB NOT NULL CHECK (jsonb_typeof(quote_snapshot) = 'object'),
  merchant_response_note TEXT,
  merchant_responded_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  ready_for_collection_at TIMESTAMPTZ,
  collected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_product_collection_orders_merchant_status_idx
  ON public.digital_gift_product_collection_orders(merchant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_product_collection_orders_store_status_idx
  ON public.digital_gift_product_collection_orders(merchant_store_id, status, created_at DESC);

ALTER TABLE public.digital_gift_product_collection_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_orders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.digital_gift_product_collection_orders TO service_role;

COMMENT ON TABLE public.digital_gift_product_collection_orders IS
'Paid merchant-product digital gift collection orders. The recipient collects from the approved partner store; Rewario does not deliver these marketplace products. No Credits ledger is issued for this route.';

CREATE OR REPLACE FUNCTION private.merchant_gift_listing_is_current(p_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ok BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.digital_gift_compositions c
    JOIN public.marketplace_merchant_product_listings l
      ON l.id = c.merchant_listing_id
     AND l.store_id = c.merchant_store_id
    JOIN public.marketplace_merchant_stores s
      ON s.id = c.merchant_store_id
     AND s.city_id = c.recipient_city_id
    JOIN public.cities city
      ON city.id = c.recipient_city_id
    JOIN public.marketplace_products p
      ON p.id = l.product_id
    JOIN public.marketplace_merchants m
      ON m.id = s.merchant_id
    WHERE c.gift_id = p_gift_id
      AND c.route = 'merchant_product'
      AND c.purchase_total_minor = l.retail_price_minor
      AND l.currency_code = 'NGN'
      AND l.listing_status = 'published'
      AND l.availability_status = 'available'
      AND l.gift_order_supported = TRUE
      AND l.fulfilment_modes @> ARRAY['collection']::TEXT[]
      AND l.price_checked_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
      AND l.availability_checked_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
      AND l.valid_until > pg_catalog.clock_timestamp()
      AND s.store_status = 'active'
      AND city.is_active = TRUE
      AND p.product_status = 'published'
      AND p.is_gift_eligible = TRUE
      AND p.is_marketplace_eligible = TRUE
      AND m.merchant_status = 'active'
      AND m.verification_status = 'verified'
      AND m.agreement_status = 'signed'
  ) INTO v_ok;
  RETURN COALESCE(v_ok,FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION private.merchant_gift_listing_is_current(UUID)
  FROM PUBLIC, anon, authenticated, service_role;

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
        (c.route = 'rewario_credits' AND (
          c.purchase_total_minor <> v_gift.original_value_minor
          OR c.credits_value_minor IS DISTINCT FROM v_gift.original_value_minor
        ))
        OR (c.route = 'merchant_product' AND (
          c.purchase_total_minor <> v_gift.original_value_minor
          OR c.credits_value_minor IS NOT NULL
        ))
        OR c.route NOT IN ('rewario_credits','merchant_product')
      )
  ) THEN
    RAISE EXCEPTION 'Digital gift composition and payment total do not reconcile.'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.digital_gift_compositions c
    WHERE c.gift_id = p_gift_id AND c.route = 'merchant_product'
  ) AND NOT private.merchant_gift_listing_is_current(p_gift_id) THEN
    RAISE EXCEPTION 'The merchant listing is no longer current. Refresh the gift quote before checkout.'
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

CREATE OR REPLACE FUNCTION private.confirm_merchant_product_gift_payment(
  p_provider_code TEXT,
  p_payment_transaction_id UUID,
  p_verified_reference TEXT,
  p_verified_amount_minor BIGINT,
  p_verified_currency TEXT,
  p_verified_customer_email TEXT,
  p_provider_transaction_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.payment_transactions%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_composition public.digital_gift_compositions%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_status TEXT;
  v_event_key TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_provider_code NOT IN ('paystack','flutterwave')
     OR p_payment_transaction_id IS NULL
     OR p_verified_reference IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) NOT BETWEEN 8 AND 100
     OR p_verified_amount_minor IS NULL OR p_verified_amount_minor <= 0
     OR pg_catalog.upper(pg_catalog.btrim(p_verified_currency)) <> 'NGN'
     OR p_verified_customer_email IS NULL
     OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_provider_transaction_id IS NULL
     OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
  THEN
    RAISE EXCEPTION 'Verified merchant-product payment data is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_payment
  FROM public.payment_transactions p
  WHERE p.id = p_payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment transaction was not found.'; END IF;

  IF v_payment.payment_purpose <> 'gift_purchase'
     OR v_payment.related_entity_type <> 'gift'
     OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
     OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code)) <> 'NGN'
     OR pg_catalog.upper(pg_catalog.btrim(p_verified_currency)) <> 'NGN'
     OR pg_catalog.lower(pg_catalog.btrim(v_payment.customer_email))
        IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
     OR NOT EXISTS (
       SELECT 1 FROM public.payment_providers pp
       WHERE pp.id = v_payment.provider_id AND pp.provider_code = p_provider_code
     )
  THEN
    RAISE EXCEPTION 'Verified provider payment does not match the immutable Rewario payment.';
  END IF;

  SELECT * INTO v_gift
  FROM public.digital_gifts g
  WHERE g.id = v_payment.related_entity_id
  FOR UPDATE;
  IF NOT FOUND OR v_gift.sender_user_id IS DISTINCT FROM v_payment.user_id THEN
    RAISE EXCEPTION 'Payment gift ownership is inconsistent.';
  END IF;

  SELECT * INTO v_composition
  FROM public.digital_gift_compositions c
  WHERE c.gift_id = v_gift.id AND c.route = 'merchant_product'
  FOR SHARE;
  IF NOT FOUND
     OR v_composition.credits_value_minor IS NOT NULL
     OR v_composition.purchase_total_minor IS DISTINCT FROM v_payment.amount_minor
     OR v_gift.original_value_minor IS DISTINCT FROM v_payment.amount_minor
  THEN
    RAISE EXCEPTION 'Payment is not for a valid merchant-product gift composition.';
  END IF;

  IF v_payment.status = 'succeeded' THEN
    SELECT * INTO v_order
    FROM public.digital_gift_product_collection_orders o
    WHERE o.payment_transaction_id = v_payment.id AND o.gift_id = v_gift.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Successful merchant-product payment is missing its collection order.';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'payment_transaction_id',v_payment.id,
      'gift_id',v_gift.id,
      'collection_order_id',v_order.id,
      'payment_status',v_payment.status,
      'collection_status',v_order.status,
      'funded',FALSE,
      'replayed',TRUE
    );
  END IF;

  IF v_payment.status NOT IN ('pending','processing')
     OR v_gift.status NOT IN ('draft','payment_pending')
     OR (v_gift.payment_transaction_id IS NOT NULL AND v_gift.payment_transaction_id <> v_payment.id)
  THEN
    RAISE EXCEPTION 'Merchant-product gift is not awaiting payment confirmation.';
  END IF;

  SELECT * INTO v_listing
  FROM public.marketplace_merchant_product_listings l
  WHERE l.id = v_composition.merchant_listing_id
  FOR SHARE;
  SELECT * INTO v_store
  FROM public.marketplace_merchant_stores s
  WHERE s.id = v_composition.merchant_store_id
  FOR SHARE;

  IF private.merchant_gift_listing_is_current(v_gift.id) THEN
    v_status := 'awaiting_merchant_confirmation';
  ELSE
    v_status := 'merchant_attention_required';
  END IF;

  INSERT INTO public.digital_gift_product_collection_orders (
    gift_id,payment_transaction_id,quote_id,merchant_listing_id,merchant_store_id,
    merchant_id,product_id,variant_id,recipient_city_id,quantity,currency_code,
    unit_price_minor,total_price_minor,status,composition_snapshot,quote_snapshot
  ) VALUES (
    v_gift.id,v_payment.id,v_composition.quote_id,v_composition.merchant_listing_id,
    v_composition.merchant_store_id,v_store.merchant_id,v_listing.product_id,
    v_listing.variant_id,v_composition.recipient_city_id,1,'NGN',
    v_composition.purchase_total_minor,v_composition.purchase_total_minor,v_status,
    v_composition.composition_snapshot,v_composition.quote_snapshot
  )
  ON CONFLICT (gift_id) DO NOTHING
  RETURNING * INTO v_order;

  IF NOT FOUND THEN
    SELECT * INTO v_order
    FROM public.digital_gift_product_collection_orders o
    WHERE o.gift_id = v_gift.id AND o.payment_transaction_id = v_payment.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A conflicting merchant collection order exists.';
    END IF;
  END IF;

  UPDATE public.digital_gifts
  SET payment_transaction_id = v_payment.id,
      status = 'paid',
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_gift.id;

  UPDATE public.payment_transactions
  SET status = 'succeeded'
  WHERE id = v_payment.id;

  v_event_key := p_provider_code || '-merchant-product-payment:' || v_payment.id::TEXT;
  INSERT INTO public.payment_events (
    transaction_id,provider_id,event_type,event_source,idempotency_key,
    processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,'payment.verified.success','verification',
    v_event_key,'processed',
    pg_catalog.jsonb_build_object(
      'provider',p_provider_code,
      'provider_transaction_id',p_provider_transaction_id,
      'reference',p_verified_reference,
      'amount_minor',v_payment.amount_minor,
      'currency','NGN',
      'gift_id',v_gift.id,
      'collection_order_id',v_order.id,
      'collection_status',v_order.status
    )
  ) ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'payment_transaction_id',v_payment.id,
    'gift_id',v_gift.id,
    'collection_order_id',v_order.id,
    'payment_status','succeeded',
    'collection_status',v_order.status,
    'funded',FALSE,
    'replayed',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.confirm_merchant_product_gift_payment(TEXT,UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.confirm_merchant_product_gift_payment(TEXT,UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_paystack_merchant_product_gift_payment(
  p_payment_transaction_id UUID,p_verified_reference TEXT,p_verified_amount_minor BIGINT,
  p_verified_currency TEXT,p_verified_customer_email TEXT,p_provider_transaction_id TEXT
) RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT private.confirm_merchant_product_gift_payment(
    'paystack',p_payment_transaction_id,p_verified_reference,p_verified_amount_minor,
    p_verified_currency,p_verified_customer_email,p_provider_transaction_id
  );
$function$;

CREATE OR REPLACE FUNCTION public.confirm_flutterwave_merchant_product_gift_payment(
  p_payment_transaction_id UUID,p_verified_reference TEXT,p_verified_amount_minor BIGINT,
  p_verified_currency TEXT,p_verified_customer_email TEXT,p_provider_transaction_id TEXT
) RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT private.confirm_merchant_product_gift_payment(
    'flutterwave',p_payment_transaction_id,p_verified_reference,p_verified_amount_minor,
    p_verified_currency,p_verified_customer_email,p_provider_transaction_id
  );
$function$;

REVOKE ALL ON FUNCTION public.confirm_paystack_merchant_product_gift_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_paystack_merchant_product_gift_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  TO service_role;
REVOKE ALL ON FUNCTION public.confirm_flutterwave_merchant_product_gift_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_flutterwave_merchant_product_gift_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.activate_paid_gift_with_credentials(
    p_gift_id UUID,
    p_reveal_pin_hash TEXT,
    p_redemption_secret_hash TEXT,
    p_payload_ciphertext TEXT,
    p_payload_nonce TEXT,
    p_encryption_key_version TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_payment public.payment_transactions%ROWTYPE;
    v_provider_code TEXT;
    v_ledger_key TEXT;
    v_ledger public.gift_value_ledger_entries%ROWTYPE;
    v_outbox public.gift_credential_outbox%ROWTYPE;
BEGIN
    IF p_gift_id IS NULL
       OR p_reveal_pin_hash IS NULL
       OR p_reveal_pin_hash !~ '^[a-f0-9]{64}$'
       OR p_redemption_secret_hash IS NULL
       OR p_redemption_secret_hash !~ '^[a-f0-9]{64}$'
       OR p_payload_ciphertext IS NULL
       OR char_length(p_payload_ciphertext) < 24
       OR p_payload_ciphertext !~ '^[A-Za-z0-9+/]+={0,2}$'
       OR p_payload_nonce IS NULL
       OR p_payload_nonce !~ '^[a-f0-9]{24}$'
       OR p_encryption_key_version IS NULL
       OR p_encryption_key_version !~ '^[A-Za-z0-9._-]{1,32}$'
    THEN
        RAISE EXCEPTION 'Gift activation credential payload is invalid.';
    END IF;

    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift was not found.';
    END IF;

    -- Repeated activation must return the existing outbox record and
    -- must never replace the already-issued hashes or encrypted payload.
    IF v_gift.status <> 'paid' THEN
        SELECT *
        INTO v_outbox
        FROM public.gift_credential_outbox o
        WHERE o.gift_id = v_gift.id;

        IF NOT FOUND
           OR v_gift.status NOT IN (
               'activated', 'delivered', 'scheduled', 'opened',
               'partially_redeemed', 'redeemed', 'expired', 'refunded'
           )
        THEN
            RAISE EXCEPTION 'Gift is not eligible for activation.';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'gift_id', v_gift.id,
            'gift_status', v_gift.status,
            'outbox_id', v_outbox.id,
            'outbox_status', v_outbox.status,
            'activated_at', v_gift.activated_at,
            'replayed', TRUE
        );
    END IF;

    IF v_gift.payment_transaction_id IS NULL THEN
        RAISE EXCEPTION 'Paid gift has no linked payment transaction.';
    END IF;

    SELECT *
    INTO v_payment
    FROM public.payment_transactions p
    WHERE p.id = v_gift.payment_transaction_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_payment.status <> 'succeeded'
       OR v_payment.payment_purpose <> 'gift_purchase'
       OR v_payment.related_entity_type <> 'gift'
       OR v_payment.related_entity_id IS DISTINCT FROM v_gift.id
       OR v_payment.user_id IS DISTINCT FROM v_gift.sender_user_id
       OR v_payment.amount_minor IS DISTINCT FROM v_gift.original_value_minor
       OR pg_catalog.btrim(v_payment.currency_code)
            IS DISTINCT FROM pg_catalog.btrim(v_gift.currency_code)
       OR v_payment.currency_exponent IS DISTINCT FROM v_gift.currency_exponent
    THEN
        RAISE EXCEPTION 'Gift does not have a matching successful payment.';
    END IF;

    SELECT pp.provider_code
    INTO v_provider_code
    FROM public.payment_providers pp
    WHERE pp.id = v_payment.provider_id;

    IF v_provider_code = 'paystack' THEN
        v_ledger_key := 'paystack-gift-issuance:' || v_payment.id::TEXT;
    ELSIF v_provider_code = 'flutterwave' THEN
        v_ledger_key := 'flutterwave-gift-issuance:' || v_payment.id::TEXT;
    ELSE
        RAISE EXCEPTION 'Gift payment provider is not supported for activation.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.digital_gift_compositions c WHERE c.gift_id = v_gift.id
    ) OR EXISTS (
        SELECT 1 FROM public.digital_gift_compositions c
        WHERE c.gift_id = v_gift.id AND c.route = 'rewario_credits'
    ) THEN
        SELECT *
        INTO v_ledger
        FROM public.gift_value_ledger_entries e
        WHERE e.idempotency_key = v_ledger_key
          AND e.gift_id = v_gift.id;

        IF NOT FOUND
           OR v_ledger.amount_minor IS DISTINCT FROM v_payment.amount_minor
           OR v_ledger.entry_type <> 'issuance'
           OR v_ledger.direction <> 'credit'
        THEN
            RAISE EXCEPTION 'Paid Credits gift is missing its matching value-issuance ledger entry.';
        END IF;
    ELSIF EXISTS (
        SELECT 1
        FROM public.digital_gift_compositions c
        JOIN public.digital_gift_product_collection_orders o
          ON o.gift_id = c.gift_id
         AND o.payment_transaction_id = v_payment.id
        WHERE c.gift_id = v_gift.id
          AND c.route = 'merchant_product'
          AND o.status IN (
            'awaiting_merchant_confirmation',
            'merchant_attention_required',
            'confirmed',
            'ready_for_collection',
            'collected'
          )
    ) THEN
        IF EXISTS (
            SELECT 1 FROM public.gift_value_ledger_entries e
            WHERE e.gift_id = v_gift.id
              AND e.entry_type = 'issuance'
        ) THEN
            RAISE EXCEPTION 'Merchant product gifts must not issue Rewario Credits.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Paid gift has no valid route-specific payment record.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.gift_credential_outbox o
        WHERE o.gift_id = v_gift.id
    ) THEN
        RAISE EXCEPTION 'Gift credential outbox already exists for a non-activated gift.';
    END IF;

    UPDATE public.digital_gifts
    SET
        reveal_pin_hash = p_reveal_pin_hash,
        redemption_secret_hash = p_redemption_secret_hash,
        status = 'activated',
        activated_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id
      AND status = 'paid'
    RETURNING * INTO v_gift;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift activation state could not be committed.';
    END IF;

    INSERT INTO public.gift_credential_outbox (
        gift_id,
        payload_ciphertext,
        payload_nonce,
        encryption_key_version,
        status,
        idempotency_key
    )
    VALUES (
        v_gift.id,
        p_payload_ciphertext,
        p_payload_nonce,
        p_encryption_key_version,
        'pending',
        'gift-credentials:' || v_gift.id::TEXT
    )
    RETURNING * INTO v_outbox;

    RETURN pg_catalog.jsonb_build_object(
        'gift_id', v_gift.id,
        'gift_status', 'activated',
        'outbox_id', v_outbox.id,
        'outbox_status', v_outbox.status,
        'activated_at', v_gift.activated_at,
        'replayed', FALSE
    );
END;
$function$;


REVOKE ALL ON FUNCTION public.activate_paid_gift_with_credentials(UUID,TEXT,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.activate_paid_gift_with_credentials(UUID,TEXT,TEXT,TEXT,TEXT,TEXT)
  TO service_role;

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
     AND NOT (
       EXISTS (
         SELECT 1
         FROM public.digital_gift_compositions c
         JOIN public.digital_gift_product_collection_orders o ON o.gift_id = c.gift_id
         WHERE c.gift_id = NEW.id
           AND c.route = 'merchant_product'
           AND o.payment_transaction_id = NEW.payment_transaction_id
           AND o.status IN (
             'awaiting_merchant_confirmation','merchant_attention_required',
             'confirmed','ready_for_collection','collected'
           )
       )
     )
  THEN
    RAISE EXCEPTION 'Merchant-product gift requires a paid collection order before activation.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_digital_gift_route_activation()
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
