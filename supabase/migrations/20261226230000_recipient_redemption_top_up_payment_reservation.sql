-- REWARIO STAGE 9.5.131 — RECIPIENT TOP-UP PAYMENT RESERVATION AND CHECKOUT IDENTITY
-- The control remains fail-closed. No checkout is enabled by this migration.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_recipient_redemption_top_up_checkout_context(
  p_quote_id UUID,
  p_recipient_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_enabled BOOLEAN;
BEGIN
  SELECT checkout_enabled INTO v_enabled
  FROM private.gift_redemption_top_up_controls
  WHERE singleton = TRUE;

  SELECT * INTO v_quote
  FROM private.gift_redemption_top_up_quotes
  WHERE id = p_quote_id AND recipient_user_id = p_recipient_user_id;

  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote is unavailable.'; END IF;
  IF v_quote.status NOT IN ('approved','checkout_pending') OR v_quote.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Recipient quote is not approved or has expired.';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'quote_id',v_quote.id,'gift_id',v_quote.gift_id,'recipient_user_id',v_quote.recipient_user_id,
    'status',v_quote.status,'shortfall_minor',v_quote.shortfall_minor::TEXT,
    'currency_code',pg_catalog.btrim(v_quote.currency_code),'expires_at',v_quote.expires_at,
    'approval_terms_snapshot',v_quote.approval_terms_snapshot,
    'approval_terms_sha256',v_quote.approval_terms_sha256,
    'checkout_enabled',COALESCE(v_enabled,FALSE)
  );
END;
$function$;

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
  v_session public.gift_access_sessions%ROWTYPE;
  v_config public.payment_provider_configs%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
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

  SELECT * INTO v_session FROM public.gift_access_sessions
  WHERE id=v_quote.authorization_session_id AND gift_id=v_quote.gift_id
    AND session_scope='redemption' AND session_status='active'
    AND recipient_user_id=p_recipient_user_id AND expires_at > pg_catalog.clock_timestamp()
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient redemption session is no longer active.'; END IF;

  IF v_quote.payment_transaction_id IS NOT NULL THEN
    SELECT * INTO v_payment FROM public.payment_transactions
    WHERE id=v_quote.payment_transaction_id FOR UPDATE;
    IF NOT FOUND OR v_payment.user_id <> p_recipient_user_id
       OR v_payment.payment_purpose <> 'redemption_top_up'
       OR v_payment.related_entity_type <> 'gift_redemption_top_up'
       OR v_payment.related_entity_id <> v_quote.id
       OR v_payment.amount_minor <> v_quote.shortfall_minor
       OR v_payment.currency_code <> v_quote.currency_code
       OR v_payment.payment_method <> p_payment_method
       OR v_payment.provider_config_id <> p_provider_config_id
    THEN RAISE EXCEPTION 'Existing recipient top-up payment identity or original provider route is inconsistent.'; END IF;
    RETURN v_payment;
  END IF;

  IF v_quote.status <> 'approved' THEN RAISE EXCEPTION 'Recipient quote already has a checkout attempt.'; END IF;

  SELECT * INTO v_config FROM public.payment_provider_configs
  WHERE id=p_provider_config_id AND country_id=(SELECT country_id FROM public.digital_gifts WHERE id=v_quote.gift_id)
    AND currency_code=v_quote.currency_code AND payment_method=p_payment_method
    AND is_enabled=TRUE AND maintenance_mode=FALSE
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment route is unavailable.'; END IF;
  IF (v_config.minimum_amount_minor IS NOT NULL AND v_quote.shortfall_minor < v_config.minimum_amount_minor)
     OR (v_config.maximum_amount_minor IS NOT NULL AND v_quote.shortfall_minor > v_config.maximum_amount_minor)
  THEN RAISE EXCEPTION 'Shortfall is outside this payment route amount limits.'; END IF;

  SELECT * INTO v_provider FROM public.payment_providers
  WHERE id=v_config.provider_id AND is_active=TRUE AND maintenance_mode=FALSE AND supports_collections=TRUE
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment provider is unavailable.'; END IF;
  IF v_provider.provider_code NOT IN ('paystack','flutterwave') THEN
    RAISE EXCEPTION 'Unsupported recipient top-up provider.';
  END IF;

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
    p_idempotency_key,'gift_redemption_top_up',v_quote.id,pg_catalog.lower(pg_catalog.btrim(p_customer_email))
  ) RETURNING * INTO v_payment;

  UPDATE private.gift_redemption_top_up_quotes
  SET payment_transaction_id=v_payment.id,status='checkout_pending',updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_quote.id AND status='approved' AND payment_transaction_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recipient quote could not be linked to its payment.'; END IF;
  RETURN v_payment;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_payment_checkout_initialization(
  p_payment_id UUID,
  p_claim_token UUID,
  p_lease_seconds INTEGER DEFAULT 90
)
RETURNS TABLE (
  initialization_status TEXT,
  claim_token UUID,
  lease_expires_at TIMESTAMPTZ,
  checkout_url TEXT,
  provider_code TEXT,
  provider_reference TEXT,
  attempt_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.payment_transactions%ROWTYPE;
  v_provider_code TEXT;
  v_expected_provider_reference TEXT;
  v_state private.payment_checkout_initializations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_payment_id IS NULL OR p_claim_token IS NULL
     OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 300
  THEN
    RAISE EXCEPTION 'Invalid checkout initialization claim parameters';
  END IF;

  SELECT p.*
    INTO v_payment
    FROM public.payment_transactions AS p
    JOIN public.payment_providers AS pp ON pp.id = p.provider_id
   WHERE p.id = p_payment_id
     AND p.payment_purpose IN ('gift_purchase','redemption_top_up')
     AND p.status IN ('created', 'pending', 'processing')
     AND pp.provider_code IN ('paystack', 'flutterwave')
   FOR UPDATE OF p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment is not eligible for checkout initialization';
  END IF;

  SELECT pp.provider_code
    INTO v_provider_code
    FROM public.payment_providers AS pp
   WHERE pp.id = v_payment.provider_id;

  v_expected_provider_reference :=
    COALESCE(v_payment.provider_reference, v_payment.merchant_reference);

  IF pg_catalog.length(pg_catalog.btrim(v_expected_provider_reference)) NOT BETWEEN 8 AND 100 THEN
    RAISE EXCEPTION 'Original provider reference is invalid for checkout initialization';
  END IF;

  INSERT INTO private.payment_checkout_initializations (
    payment_id, provider_code, provider_reference
  ) VALUES (
    p_payment_id, v_provider_code, v_expected_provider_reference
  )
  ON CONFLICT (payment_id) DO NOTHING;

  SELECT s.*
    INTO v_state
    FROM private.payment_checkout_initializations AS s
   WHERE s.payment_id = p_payment_id
   FOR UPDATE;

  IF v_state.provider_code IS DISTINCT FROM v_provider_code
     OR v_state.provider_reference IS DISTINCT FROM v_expected_provider_reference
  THEN
    RAISE EXCEPTION 'Checkout initialization identity is immutable';
  END IF;

  -- A worker that disappeared may have reached the provider. Expiry therefore
  -- closes the attempt as unknown and never returns it to not_started.
  -- This deliberately trades checkout availability for duplicate-session safety.
  IF v_state.initialization_status = 'initializing'
     AND v_state.lease_expires_at <= v_now
  THEN
    UPDATE private.payment_checkout_initializations AS s
       SET initialization_status = 'unknown',
           claim_token = NULL,
           lease_expires_at = NULL,
           last_error_code = 'initialization_lease_expired',
           updated_at = v_now
     WHERE s.payment_id = p_payment_id
    RETURNING s.* INTO v_state;
  ELSIF v_state.initialization_status = 'not_started' THEN
    UPDATE private.payment_checkout_initializations AS s
       SET initialization_status = 'initializing',
           claim_token = p_claim_token,
           lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
           attempt_count = s.attempt_count + 1,
           updated_at = v_now,
           last_error_code = NULL
     WHERE s.payment_id = p_payment_id
    RETURNING s.* INTO v_state;
  END IF;

  RETURN QUERY SELECT
    v_state.initialization_status,
    CASE WHEN v_state.initialization_status = 'initializing'
              AND v_state.claim_token = p_claim_token
         THEN v_state.claim_token ELSE NULL END,
    v_state.lease_expires_at,
    v_state.checkout_url,
    v_state.provider_code,
    v_state.provider_reference,
    v_state.attempt_count;
END;
$function$;



REVOKE ALL ON FUNCTION public.get_recipient_redemption_top_up_checkout_context(UUID,UUID) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.reserve_recipient_redemption_top_up_payment(UUID,UUID,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_recipient_redemption_top_up_checkout_context(UUID,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_recipient_redemption_top_up_payment(UUID,UUID,UUID,TEXT,TEXT,TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.claim_payment_checkout_initialization(UUID,UUID,INTEGER) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_payment_checkout_initialization(UUID,UUID,INTEGER) TO service_role;

DO $verify$
BEGIN
 IF has_function_privilege('anon','public.get_recipient_redemption_top_up_checkout_context(uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Recipient top-up payment RPC permissions are unsafe.'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE oid='public.claim_payment_checkout_initialization(uuid,uuid,integer)'::regprocedure AND pg_catalog.pg_get_functiondef(oid) LIKE '%redemption_top_up%')
 THEN RAISE EXCEPTION 'Durable checkout initialization does not accept recipient top-up payments.'; END IF;
END;
$verify$;

COMMIT;
