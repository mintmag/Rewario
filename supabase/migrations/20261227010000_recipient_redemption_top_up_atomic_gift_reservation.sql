-- REWARIO STAGE 9.5.132 — ATOMIC GIFT CONTRIBUTION RESERVATION FOR RECIPIENT TOP-UPS
-- A top-up payment may only be created in the same database transaction that
-- reserves the gift-funded contribution and links the exact redemption order.
-- Checkout remains disabled by the separate fail-closed control.
BEGIN;

CREATE OR REPLACE FUNCTION public.reserve_recipient_redemption_top_up_payment(
  p_quote_id UUID,
  p_recipient_user_id UUID,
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
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_config public.payment_provider_configs%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_order public.gift_redemption_orders%ROWTYPE;
  v_order_result JSONB;
  v_option_id UUID;
  v_listing_id UUID;
  v_enabled BOOLEAN;
  v_reference TEXT;
BEGIN
  IF p_quote_id IS NULL OR p_recipient_user_id IS NULL OR p_provider_config_id IS NULL
     OR p_payment_method NOT IN ('card','bank_transfer','bank_account','ussd','mobile_money','other')
     OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9._:-]{16,200}$'
     OR p_customer_email IS NULL OR p_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  THEN RAISE EXCEPTION 'Recipient top-up payment request is invalid.'; END IF;

  SELECT checkout_enabled INTO v_enabled
  FROM private.gift_redemption_top_up_controls WHERE singleton = TRUE;
  IF COALESCE(v_enabled,FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Recipient top-up checkout is not enabled.';
  END IF;

  SELECT * INTO v_quote FROM private.gift_redemption_top_up_quotes
  WHERE id=p_quote_id AND recipient_user_id=p_recipient_user_id FOR UPDATE;
  IF NOT FOUND OR v_quote.status NOT IN ('approved','checkout_pending')
     OR v_quote.expires_at <= pg_catalog.clock_timestamp()
     OR v_quote.recipient_approved_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_quote.approval_terms_snapshot IS NULL OR v_quote.approval_terms_sha256 IS NULL
  THEN RAISE EXCEPTION 'Approved recipient quote is unavailable or expired.'; END IF;

  IF v_quote.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_payment FROM public.payment_transactions
    WHERE id=v_quote.payment_transaction_id FOR UPDATE;
    SELECT * INTO v_order FROM public.gift_redemption_orders
    WHERE id=v_quote.redemption_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.gift_id <> v_quote.gift_id
       OR v_order.recipient_user_id IS DISTINCT FROM p_recipient_user_id
       OR v_order.amount_minor <> v_quote.gift_contribution_minor
       OR v_order.status NOT IN ('pending','processing')
       OR v_order.details->>'offer_reference' IS DISTINCT FROM v_quote.item_snapshot->>'listing_id'
       OR v_payment.id IS NULL OR v_payment.user_id <> p_recipient_user_id
       OR v_payment.payment_purpose <> 'redemption_top_up'
       OR v_payment.related_entity_type <> 'gift_redemption_top_up'
       OR v_payment.related_entity_id <> v_quote.id
       OR v_payment.amount_minor <> v_quote.shortfall_minor
       OR v_payment.currency_code <> v_quote.currency_code
       OR v_payment.payment_method <> p_payment_method
       OR v_payment.provider_config_id <> p_provider_config_id
    THEN RAISE EXCEPTION 'Existing top-up payment, order reservation or original provider route is inconsistent.'; END IF;
    RETURN v_payment;
  END IF;

  IF v_quote.status <> 'approved' OR v_quote.redemption_order_id IS NOT NULL THEN
    RAISE EXCEPTION 'Recipient quote already has an order or checkout attempt.';
  END IF;

  -- Revalidate the immutable quote against the live listing before reserving
  -- either side of the transaction. The listing row is locked against repricing.
  v_listing_id := (v_quote.item_snapshot->>'listing_id')::UUID;
  PERFORM 1
  FROM public.marketplace_merchant_product_listings l
  JOIN public.marketplace_products p ON p.id=l.product_id
  JOIN public.marketplace_merchant_stores s ON s.id=l.store_id
  JOIN public.marketplace_merchants m ON m.id=s.merchant_id
  WHERE l.id=v_listing_id
    AND l.product_id=(v_quote.item_snapshot->>'product_id')::UUID
    AND l.variant_id IS NOT DISTINCT FROM NULLIF(v_quote.item_snapshot->>'variant_id','')::UUID
    AND l.retail_price_minor=v_quote.item_price_minor
    AND l.currency_code=v_quote.currency_code
    AND l.listing_status='published' AND l.availability_status='available'
    AND l.gift_order_supported=TRUE
    AND p.product_status='published' AND p.is_gift_eligible=TRUE
    AND s.id=(v_quote.item_snapshot->>'store_id')::UUID AND s.store_status='active'
    AND m.id=(v_quote.item_snapshot->>'merchant_id')::UUID
    AND m.merchant_status='active' AND m.verification_status='verified'
    AND m.agreement_status='signed'
    AND l.price_checked_at >= pg_catalog.clock_timestamp()-INTERVAL '24 hours'
    AND l.availability_checked_at >= pg_catalog.clock_timestamp()-INTERVAL '24 hours'
    AND (l.valid_until IS NULL OR l.valid_until > pg_catalog.clock_timestamp())
  FOR SHARE OF l,p,s,m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The quoted merchant product, price or availability has changed.';
  END IF;

  SELECT id INTO v_option_id
  FROM public.gift_redemption_options
  WHERE option_code='merchant_voucher_ng' AND country_code='NG'
    AND currency_code=v_quote.currency_code AND is_enabled=TRUE
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant product redemption is not enabled for this currency.';
  END IF;

  SELECT * INTO v_config FROM public.payment_provider_configs
  WHERE id=p_provider_config_id
    AND country_id=(SELECT country_id FROM public.digital_gifts WHERE id=v_quote.gift_id)
    AND currency_code=v_quote.currency_code AND payment_method=p_payment_method
    AND is_enabled=TRUE AND maintenance_mode=FALSE
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment route is unavailable.'; END IF;
  IF (v_config.minimum_amount_minor IS NOT NULL AND v_quote.shortfall_minor < v_config.minimum_amount_minor)
     OR (v_config.maximum_amount_minor IS NOT NULL AND v_quote.shortfall_minor > v_config.maximum_amount_minor)
  THEN RAISE EXCEPTION 'Shortfall is outside this payment route amount limits.'; END IF;

  SELECT * INTO v_provider FROM public.payment_providers
  WHERE id=v_config.provider_id AND is_active=TRUE
    AND maintenance_mode=FALSE AND supports_collections=TRUE
  FOR SHARE;
  IF NOT FOUND OR v_provider.provider_code NOT IN ('paystack','flutterwave') THEN
    RAISE EXCEPTION 'Supported payment provider is unavailable.';
  END IF;

  -- This existing reservation RPC locks the gift, session and value account,
  -- then creates a pending order and reserves only the gift contribution.
  -- Any later error in this function rolls the order and reservation back.
  v_order_result := public.reserve_gift_redemption_order(
    v_quote.gift_id,
    (SELECT access_token_hash FROM public.gift_access_sessions
      WHERE id=v_quote.authorization_session_id),
    v_option_id,
    v_quote.gift_contribution_minor,
    pg_catalog.jsonb_build_object(
      'offer_reference',v_listing_id::TEXT,
      'top_up_quote_id',v_quote.id::TEXT,
      'item_price_minor',v_quote.item_price_minor::TEXT,
      'gift_contribution_minor',v_quote.gift_contribution_minor::TEXT,
      'recipient_top_up_minor',v_quote.shortfall_minor::TEXT,
      'currency_code',pg_catalog.btrim(v_quote.currency_code)
    ),
    'rwt-redemption-order:' || v_quote.id::TEXT,
    p_recipient_user_id
  );
  IF v_order_result->>'status' NOT IN ('pending','processing')
     OR v_order_result->>'order_id' IS NULL THEN
    RAISE EXCEPTION 'Gift contribution could not be reserved for this redemption.';
  END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET redemption_order_id=(v_order_result->>'order_id')::UUID,
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_quote.id AND redemption_order_id IS NULL AND status='approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'The reserved redemption order could not be linked to its quote.'; END IF;

  v_reference := 'RWT-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(gen_random_uuid()::text,'-',''),1,24));
  INSERT INTO public.payment_transactions (
    user_id,country_id,provider_id,provider_config_id,currency_code,currency_exponent,
    amount_minor,payment_method,payment_purpose,status,merchant_reference,provider_reference,
    idempotency_key,related_entity_type,related_entity_id,customer_email
  ) VALUES (
    p_recipient_user_id,
    (SELECT country_id FROM public.digital_gifts WHERE id=v_quote.gift_id),
    v_provider.id,v_config.id,v_quote.currency_code,2,v_quote.shortfall_minor,
    p_payment_method,'redemption_top_up','created',v_reference,v_reference,
    p_idempotency_key,'gift_redemption_top_up',v_quote.id,
    pg_catalog.lower(pg_catalog.btrim(p_customer_email))
  ) RETURNING * INTO v_payment;

  UPDATE private.gift_redemption_top_up_quotes
  SET payment_transaction_id=v_payment.id,status='checkout_pending',
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_quote.id AND status='approved' AND payment_transaction_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be linked to its payment.'; END IF;
  RETURN v_payment;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_recipient_redemption_top_up_payment(UUID,UUID,UUID,TEXT,TEXT,TEXT)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_recipient_redemption_top_up_payment(UUID,UUID,UUID,TEXT,TEXT,TEXT)
TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Atomic recipient top-up reservation permissions are unsafe.'; END IF;
  IF pg_catalog.pg_get_functiondef('public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)'::regprocedure)
     NOT LIKE '%reserve_gift_redemption_order%'
  THEN RAISE EXCEPTION 'Recipient top-up payment does not atomically reserve gift value.'; END IF;
END;
$verify$;

COMMENT ON FUNCTION public.reserve_recipient_redemption_top_up_payment(UUID,UUID,UUID,TEXT,TEXT,TEXT) IS
'Atomically reserves the recipient-owned gift contribution, creates and links the exact merchant redemption order, and creates the recipient-owned shortfall payment transaction. Checkout remains separately disabled until trusted settlement is complete.';
COMMIT;
