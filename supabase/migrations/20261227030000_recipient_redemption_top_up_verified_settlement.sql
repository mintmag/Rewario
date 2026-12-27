-- REWARIO STAGE 9.5.133 — TRUSTED RECIPIENT TOP-UP PAYMENT SETTLEMENT
-- Only the verified provider webhook may call these service-role RPCs.
-- Payment settlement and quote paid-state transition commit atomically.
BEGIN;


CREATE OR REPLACE FUNCTION public.confirm_paystack_redemption_top_up_payment(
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
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_order public.gift_redemption_orders%ROWTYPE;
  v_provider_code TEXT;
  v_existing_provider_tx TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_payment_transaction_id IS NULL
     OR p_verified_reference IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) NOT BETWEEN 8 AND 100
     OR p_verified_amount_minor IS NULL OR p_verified_amount_minor <= 0
     OR pg_catalog.upper(pg_catalog.btrim(COALESCE(p_verified_currency,''))) <> 'NGN'
     OR p_verified_customer_email IS NULL
     OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_provider_transaction_id IS NULL
     OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
  THEN RAISE EXCEPTION 'Verified paystack recipient top-up payment data is invalid.'; END IF;

  SELECT * INTO v_payment FROM public.payment_transactions
  WHERE id=p_payment_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment was not found.'; END IF;

  SELECT provider_code INTO v_provider_code FROM public.payment_providers
  WHERE id=v_payment.provider_id;
  IF v_provider_code IS DISTINCT FROM 'paystack' THEN
    RAISE EXCEPTION 'Recipient top-up payment is not routed to paystack.';
  END IF;

  IF v_payment.payment_purpose <> 'redemption_top_up'
     OR v_payment.related_entity_type <> 'gift_redemption_top_up'
     OR v_payment.related_entity_id IS NULL
     OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
     OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code)) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(p_verified_currency))
     OR v_payment.currency_exponent <> 2
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_payment.customer_email,''))) IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
  THEN RAISE EXCEPTION 'Verified paystack payment does not match the immutable recipient top-up transaction.'; END IF;

  SELECT * INTO v_quote FROM private.gift_redemption_top_up_quotes
  WHERE id=v_payment.related_entity_id FOR UPDATE;
  IF NOT FOUND
     OR v_quote.payment_transaction_id IS DISTINCT FROM v_payment.id
     OR v_quote.recipient_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.recipient_approved_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.status NOT IN ('checkout_pending','paid')
     OR (v_quote.expires_at <= v_now AND v_payment.created_at > v_quote.expires_at)
     OR v_quote.shortfall_minor IS DISTINCT FROM v_payment.amount_minor
     OR v_quote.currency_code IS DISTINCT FROM v_payment.currency_code
     OR v_quote.approval_terms_snapshot IS NULL
     OR v_quote.approval_terms_sha256 IS NULL
     OR v_quote.redemption_order_id IS NULL
  THEN RAISE EXCEPTION 'Approved recipient quote or linked redemption order is unavailable or inconsistent.'; END IF;

  SELECT * INTO v_order FROM public.gift_redemption_orders
  WHERE id=v_quote.redemption_order_id FOR UPDATE;
  IF NOT FOUND
     OR v_order.gift_id IS DISTINCT FROM v_quote.gift_id
     OR v_order.recipient_user_id IS DISTINCT FROM v_quote.recipient_user_id
     OR v_order.amount_minor IS DISTINCT FROM v_quote.gift_contribution_minor
     OR v_order.status NOT IN ('pending','processing','fulfilled')
     OR v_order.details->>'top_up_quote_id' IS DISTINCT FROM v_quote.id::TEXT
     OR v_order.details->>'item_price_minor' IS DISTINCT FROM v_quote.item_price_minor::TEXT
     OR v_order.details->>'recipient_top_up_minor' IS DISTINCT FROM v_quote.shortfall_minor::TEXT
  THEN RAISE EXCEPTION 'Linked gift redemption reservation does not match the approved quote.'; END IF;

  v_existing_provider_tx := v_payment.provider_response_summary->>'provider_transaction_id';
  IF v_payment.status='succeeded' AND v_quote.status='paid'
     AND v_quote.payment_confirmed_at IS NOT NULL
     AND v_existing_provider_tx=p_provider_transaction_id
  THEN
    RETURN pg_catalog.jsonb_build_object(
      'payment_transaction_id',v_payment.id,'quote_id',v_quote.id,
      'redemption_order_id',v_order.id,'payment_status','succeeded',
      'quote_status','paid','redemption_status',v_order.status,'replayed',TRUE
    );
  END IF;

  IF v_payment.status NOT IN ('pending','processing')
     OR v_quote.status <> 'checkout_pending'
  THEN RAISE EXCEPTION 'Recipient top-up payment is not in a confirmable state.'; END IF;

  UPDATE public.payment_transactions
  SET status='succeeded',
      paid_at=v_now,
      provider_response_summary=COALESCE(provider_response_summary,'{}'::JSONB) ||
        pg_catalog.jsonb_build_object(
          'provider','paystack',
          'provider_transaction_id',p_provider_transaction_id,
          'verified_reference',p_verified_reference,
          'verified_amount_minor',p_verified_amount_minor::TEXT,
          'verified_currency','NGN',
          'verified_customer_email',pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email)),
          'verification','server_to_server'
        ),
      updated_at=v_now
  WHERE id=v_payment.id AND status IN ('pending','processing');
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment could not be settled.'; END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET status='paid',payment_confirmed_at=v_now,updated_at=v_now
  WHERE id=v_quote.id AND payment_transaction_id=v_payment.id AND status='checkout_pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be marked paid atomically.'; END IF;

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,
    processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,'payment.verified.redemption_top_up',
    'verification','paystack-redemption-top-up-verified:'||v_payment.id::TEXT,
    'recorded',pg_catalog.jsonb_build_object(
      'provider','paystack','provider_transaction_id',p_provider_transaction_id,
      'reference',p_verified_reference,'amount_minor',v_payment.amount_minor,
      'currency','NGN','quote_id',v_quote.id,'redemption_order_id',v_order.id
    )
  ) ON CONFLICT DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'payment_transaction_id',v_payment.id,'quote_id',v_quote.id,
    'redemption_order_id',v_order.id,'payment_status','succeeded',
    'quote_status','paid','redemption_status',v_order.status,'replayed',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_paystack_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.confirm_paystack_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
TO service_role;
COMMENT ON FUNCTION public.confirm_paystack_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT) IS
'Atomically settles an independently verified paystack recipient shortfall payment and marks its exact approved quote paid. Does not fulfil the merchant order or issue additional gift value.';


CREATE OR REPLACE FUNCTION public.confirm_flutterwave_redemption_top_up_payment(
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
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_order public.gift_redemption_orders%ROWTYPE;
  v_provider_code TEXT;
  v_existing_provider_tx TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_payment_transaction_id IS NULL
     OR p_verified_reference IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) NOT BETWEEN 8 AND 100
     OR p_verified_amount_minor IS NULL OR p_verified_amount_minor <= 0
     OR pg_catalog.upper(pg_catalog.btrim(COALESCE(p_verified_currency,''))) <> 'NGN'
     OR p_verified_customer_email IS NULL
     OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_provider_transaction_id IS NULL
     OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
  THEN RAISE EXCEPTION 'Verified flutterwave recipient top-up payment data is invalid.'; END IF;

  SELECT * INTO v_payment FROM public.payment_transactions
  WHERE id=p_payment_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment was not found.'; END IF;

  SELECT provider_code INTO v_provider_code FROM public.payment_providers
  WHERE id=v_payment.provider_id;
  IF v_provider_code IS DISTINCT FROM 'flutterwave' THEN
    RAISE EXCEPTION 'Recipient top-up payment is not routed to flutterwave.';
  END IF;

  IF v_payment.payment_purpose <> 'redemption_top_up'
     OR v_payment.related_entity_type <> 'gift_redemption_top_up'
     OR v_payment.related_entity_id IS NULL
     OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
     OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code)) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(p_verified_currency))
     OR v_payment.currency_exponent <> 2
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_payment.customer_email,''))) IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
  THEN RAISE EXCEPTION 'Verified flutterwave payment does not match the immutable recipient top-up transaction.'; END IF;

  SELECT * INTO v_quote FROM private.gift_redemption_top_up_quotes
  WHERE id=v_payment.related_entity_id FOR UPDATE;
  IF NOT FOUND
     OR v_quote.payment_transaction_id IS DISTINCT FROM v_payment.id
     OR v_quote.recipient_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.recipient_approved_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.status NOT IN ('checkout_pending','paid')
     OR (v_quote.expires_at <= v_now AND v_payment.created_at > v_quote.expires_at)
     OR v_quote.shortfall_minor IS DISTINCT FROM v_payment.amount_minor
     OR v_quote.currency_code IS DISTINCT FROM v_payment.currency_code
     OR v_quote.approval_terms_snapshot IS NULL
     OR v_quote.approval_terms_sha256 IS NULL
     OR v_quote.redemption_order_id IS NULL
  THEN RAISE EXCEPTION 'Approved recipient quote or linked redemption order is unavailable or inconsistent.'; END IF;

  SELECT * INTO v_order FROM public.gift_redemption_orders
  WHERE id=v_quote.redemption_order_id FOR UPDATE;
  IF NOT FOUND
     OR v_order.gift_id IS DISTINCT FROM v_quote.gift_id
     OR v_order.recipient_user_id IS DISTINCT FROM v_quote.recipient_user_id
     OR v_order.amount_minor IS DISTINCT FROM v_quote.gift_contribution_minor
     OR v_order.status NOT IN ('pending','processing','fulfilled')
     OR v_order.details->>'top_up_quote_id' IS DISTINCT FROM v_quote.id::TEXT
     OR v_order.details->>'item_price_minor' IS DISTINCT FROM v_quote.item_price_minor::TEXT
     OR v_order.details->>'recipient_top_up_minor' IS DISTINCT FROM v_quote.shortfall_minor::TEXT
  THEN RAISE EXCEPTION 'Linked gift redemption reservation does not match the approved quote.'; END IF;

  v_existing_provider_tx := v_payment.provider_response_summary->>'provider_transaction_id';
  IF v_payment.status='succeeded' AND v_quote.status='paid'
     AND v_quote.payment_confirmed_at IS NOT NULL
     AND v_existing_provider_tx=p_provider_transaction_id
  THEN
    RETURN pg_catalog.jsonb_build_object(
      'payment_transaction_id',v_payment.id,'quote_id',v_quote.id,
      'redemption_order_id',v_order.id,'payment_status','succeeded',
      'quote_status','paid','redemption_status',v_order.status,'replayed',TRUE
    );
  END IF;

  IF v_payment.status NOT IN ('pending','processing')
     OR v_quote.status <> 'checkout_pending'
  THEN RAISE EXCEPTION 'Recipient top-up payment is not in a confirmable state.'; END IF;

  UPDATE public.payment_transactions
  SET status='succeeded',
      paid_at=v_now,
      provider_response_summary=COALESCE(provider_response_summary,'{}'::JSONB) ||
        pg_catalog.jsonb_build_object(
          'provider','flutterwave',
          'provider_transaction_id',p_provider_transaction_id,
          'verified_reference',p_verified_reference,
          'verified_amount_minor',p_verified_amount_minor::TEXT,
          'verified_currency','NGN',
          'verified_customer_email',pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email)),
          'verification','server_to_server'
        ),
      updated_at=v_now
  WHERE id=v_payment.id AND status IN ('pending','processing');
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment could not be settled.'; END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET status='paid',payment_confirmed_at=v_now,updated_at=v_now
  WHERE id=v_quote.id AND payment_transaction_id=v_payment.id AND status='checkout_pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be marked paid atomically.'; END IF;

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,
    processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,'payment.verified.redemption_top_up',
    'verification','flutterwave-redemption-top-up-verified:'||v_payment.id::TEXT,
    'recorded',pg_catalog.jsonb_build_object(
      'provider','flutterwave','provider_transaction_id',p_provider_transaction_id,
      'reference',p_verified_reference,'amount_minor',v_payment.amount_minor,
      'currency','NGN','quote_id',v_quote.id,'redemption_order_id',v_order.id
    )
  ) ON CONFLICT DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'payment_transaction_id',v_payment.id,'quote_id',v_quote.id,
    'redemption_order_id',v_order.id,'payment_status','succeeded',
    'quote_status','paid','redemption_status',v_order.status,'replayed',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_flutterwave_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.confirm_flutterwave_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT)
TO service_role;
COMMENT ON FUNCTION public.confirm_flutterwave_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT) IS
'Atomically settles an independently verified flutterwave recipient shortfall payment and marks its exact approved quote paid. Does not fulfil the merchant order or issue additional gift value.';



CREATE OR REPLACE FUNCTION public.fail_paystack_redemption_top_up_payment(
  p_payment_transaction_id UUID,
  p_verified_reference TEXT,
  p_verified_amount_minor BIGINT,
  p_verified_currency TEXT,
  p_verified_customer_email TEXT,
  p_provider_transaction_id TEXT,
  p_failure_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.payment_transactions%ROWTYPE;
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_order_result JSONB;
  v_provider_code TEXT;
  v_existing_provider_tx TEXT;
BEGIN
  IF p_payment_transaction_id IS NULL OR p_verified_reference IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) NOT BETWEEN 8 AND 100
     OR p_verified_amount_minor IS NULL OR p_verified_amount_minor <= 0
     OR pg_catalog.upper(pg_catalog.btrim(COALESCE(p_verified_currency,''))) <> 'NGN'
     OR p_verified_customer_email IS NULL
     OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_provider_transaction_id IS NULL OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
     OR p_failure_reason IS NULL OR p_failure_reason !~ '^[a-z][a-z0-9_]{2,79}$'
  THEN RAISE EXCEPTION 'Verified paystack failed-payment data is invalid.'; END IF;

  SELECT * INTO v_payment FROM public.payment_transactions
  WHERE id=p_payment_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment was not found.'; END IF;
  SELECT provider_code INTO v_provider_code FROM public.payment_providers WHERE id=v_payment.provider_id;
  IF v_provider_code IS DISTINCT FROM 'paystack' THEN RAISE EXCEPTION 'Payment is not routed to paystack.'; END IF;

  IF v_payment.payment_purpose <> 'redemption_top_up'
     OR v_payment.related_entity_type <> 'gift_redemption_top_up'
     OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
     OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code)) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(p_verified_currency))
     OR v_payment.currency_exponent <> 2
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_payment.customer_email,''))) IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
  THEN RAISE EXCEPTION 'Verified paystack failed payment does not match its original transaction.'; END IF;

  SELECT * INTO v_quote FROM private.gift_redemption_top_up_quotes
  WHERE id=v_payment.related_entity_id FOR UPDATE;
  IF NOT FOUND OR v_quote.payment_transaction_id IS DISTINCT FROM v_payment.id
     OR v_quote.recipient_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.status NOT IN ('checkout_pending','payment_failed')
     OR v_quote.redemption_order_id IS NULL
  THEN RAISE EXCEPTION 'Recipient top-up quote is not eligible for failure reconciliation.'; END IF;

  v_existing_provider_tx := v_payment.provider_response_summary->>'provider_transaction_id';
  IF v_payment.status='failed' AND v_quote.status='payment_failed'
     AND v_existing_provider_tx=p_provider_transaction_id
  THEN
    RETURN pg_catalog.jsonb_build_object('payment_transaction_id',v_payment.id,'quote_id',v_quote.id,'status','payment_failed','replayed',TRUE);
  END IF;
  IF v_payment.status NOT IN ('pending','processing') OR v_quote.status<>'checkout_pending'
  THEN RAISE EXCEPTION 'Recipient top-up payment is not in a fail-able state.'; END IF;

  UPDATE public.payment_transactions
  SET status='failed',failure_code=p_failure_reason,
      provider_response_summary=COALESCE(provider_response_summary,'{}'::JSONB)||
        pg_catalog.jsonb_build_object('provider','paystack','provider_transaction_id',p_provider_transaction_id,'verified_reference',p_verified_reference,'verification','server_to_server','failure_reason',p_failure_reason),
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_payment.id AND status IN ('pending','processing');
  IF NOT FOUND THEN RAISE EXCEPTION 'Failed payment status could not be recorded.'; END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET status='payment_failed',updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_quote.id AND status='checkout_pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be marked payment_failed.'; END IF;

  v_order_result := public.release_gift_redemption_order(
    v_quote.redemption_order_id,'failed','recipient_top_up_payment_failed'
  );
  IF v_order_result->>'status'<>'failed' THEN RAISE EXCEPTION 'Gift contribution reservation was not released after verified payment failure.'; END IF;

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,'payment.verified.failure','verification',
    'paystack-redemption-top-up-failed:'||v_payment.id::TEXT,'recorded',
    pg_catalog.jsonb_build_object('provider','paystack','provider_transaction_id',p_provider_transaction_id,'reference',p_verified_reference,'quote_id',v_quote.id,'reason',p_failure_reason)
  ) ON CONFLICT DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('payment_transaction_id',v_payment.id,'quote_id',v_quote.id,'redemption_order_id',v_quote.redemption_order_id,'payment_status','failed','quote_status','payment_failed','reservation_release',v_order_result,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.fail_paystack_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fail_paystack_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT)
TO service_role;


CREATE OR REPLACE FUNCTION public.fail_flutterwave_redemption_top_up_payment(
  p_payment_transaction_id UUID,
  p_verified_reference TEXT,
  p_verified_amount_minor BIGINT,
  p_verified_currency TEXT,
  p_verified_customer_email TEXT,
  p_provider_transaction_id TEXT,
  p_failure_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.payment_transactions%ROWTYPE;
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_order_result JSONB;
  v_provider_code TEXT;
  v_existing_provider_tx TEXT;
BEGIN
  IF p_payment_transaction_id IS NULL OR p_verified_reference IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_verified_reference)) NOT BETWEEN 8 AND 100
     OR p_verified_amount_minor IS NULL OR p_verified_amount_minor <= 0
     OR pg_catalog.upper(pg_catalog.btrim(COALESCE(p_verified_currency,''))) <> 'NGN'
     OR p_verified_customer_email IS NULL
     OR p_verified_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_provider_transaction_id IS NULL OR p_provider_transaction_id !~ '^[0-9]{1,30}$'
     OR p_failure_reason IS NULL OR p_failure_reason !~ '^[a-z][a-z0-9_]{2,79}$'
  THEN RAISE EXCEPTION 'Verified flutterwave failed-payment data is invalid.'; END IF;

  SELECT * INTO v_payment FROM public.payment_transactions
  WHERE id=p_payment_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient top-up payment was not found.'; END IF;
  SELECT provider_code INTO v_provider_code FROM public.payment_providers WHERE id=v_payment.provider_id;
  IF v_provider_code IS DISTINCT FROM 'flutterwave' THEN RAISE EXCEPTION 'Payment is not routed to flutterwave.'; END IF;

  IF v_payment.payment_purpose <> 'redemption_top_up'
     OR v_payment.related_entity_type <> 'gift_redemption_top_up'
     OR v_payment.merchant_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.provider_reference IS DISTINCT FROM p_verified_reference
     OR v_payment.amount_minor IS DISTINCT FROM p_verified_amount_minor
     OR pg_catalog.upper(pg_catalog.btrim(v_payment.currency_code)) IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(p_verified_currency))
     OR v_payment.currency_exponent <> 2
     OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_payment.customer_email,''))) IS DISTINCT FROM pg_catalog.lower(pg_catalog.btrim(p_verified_customer_email))
  THEN RAISE EXCEPTION 'Verified flutterwave failed payment does not match its original transaction.'; END IF;

  SELECT * INTO v_quote FROM private.gift_redemption_top_up_quotes
  WHERE id=v_payment.related_entity_id FOR UPDATE;
  IF NOT FOUND OR v_quote.payment_transaction_id IS DISTINCT FROM v_payment.id
     OR v_quote.recipient_user_id IS DISTINCT FROM v_payment.user_id
     OR v_quote.status NOT IN ('checkout_pending','payment_failed')
     OR v_quote.redemption_order_id IS NULL
  THEN RAISE EXCEPTION 'Recipient top-up quote is not eligible for failure reconciliation.'; END IF;

  v_existing_provider_tx := v_payment.provider_response_summary->>'provider_transaction_id';
  IF v_payment.status='failed' AND v_quote.status='payment_failed'
     AND v_existing_provider_tx=p_provider_transaction_id
  THEN
    RETURN pg_catalog.jsonb_build_object('payment_transaction_id',v_payment.id,'quote_id',v_quote.id,'status','payment_failed','replayed',TRUE);
  END IF;
  IF v_payment.status NOT IN ('pending','processing') OR v_quote.status<>'checkout_pending'
  THEN RAISE EXCEPTION 'Recipient top-up payment is not in a fail-able state.'; END IF;

  UPDATE public.payment_transactions
  SET status='failed',failure_code=p_failure_reason,
      provider_response_summary=COALESCE(provider_response_summary,'{}'::JSONB)||
        pg_catalog.jsonb_build_object('provider','flutterwave','provider_transaction_id',p_provider_transaction_id,'verified_reference',p_verified_reference,'verification','server_to_server','failure_reason',p_failure_reason),
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_payment.id AND status IN ('pending','processing');
  IF NOT FOUND THEN RAISE EXCEPTION 'Failed payment status could not be recorded.'; END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET status='payment_failed',updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_quote.id AND status='checkout_pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be marked payment_failed.'; END IF;

  v_order_result := public.release_gift_redemption_order(
    v_quote.redemption_order_id,'failed','recipient_top_up_payment_failed'
  );
  IF v_order_result->>'status'<>'failed' THEN RAISE EXCEPTION 'Gift contribution reservation was not released after verified payment failure.'; END IF;

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,'payment.verified.failure','verification',
    'flutterwave-redemption-top-up-failed:'||v_payment.id::TEXT,'recorded',
    pg_catalog.jsonb_build_object('provider','flutterwave','provider_transaction_id',p_provider_transaction_id,'reference',p_verified_reference,'quote_id',v_quote.id,'reason',p_failure_reason)
  ) ON CONFLICT DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('payment_transaction_id',v_payment.id,'quote_id',v_quote.id,'redemption_order_id',v_quote.redemption_order_id,'payment_status','failed','quote_status','payment_failed','reservation_release',v_order_result,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.fail_flutterwave_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT)
FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fail_flutterwave_redemption_top_up_payment(UUID,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT)
TO service_role;

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT has_function_privilege('service_role','public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('anon','public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.confirm_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'paystack top-up settlement RPC permissions or security configuration are unsafe.'; END IF;
IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) OR NOT has_function_privilege('service_role','public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('anon','public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.confirm_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'flutterwave top-up settlement RPC permissions or security configuration are unsafe.'; END IF;
  IF NOT has_function_privilege('service_role','public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.fail_paystack_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'paystack failed-payment reconciliation RPC permissions are unsafe.'; END IF;
  IF NOT has_function_privilege('service_role','public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.fail_flutterwave_redemption_top_up_payment(uuid,text,bigint,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'flutterwave failed-payment reconciliation RPC permissions are unsafe.'; END IF;
END;
$verify$;
COMMIT;
