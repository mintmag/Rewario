-- REWARIO STAGE 9.5 — AUTHENTICATED RECIPIENT SHORTFALL QUOTE CREATION
-- Quote creation only. This does not create an order or payment and does not enable checkout.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_recipient_redemption_top_up_quote(
  p_gift_id UUID,
  p_access_token_hash TEXT,
  p_recipient_user_id UUID,
  p_idempotency_key TEXT,
  p_item_price_minor BIGINT,
  p_item_snapshot JSONB,
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_session public.gift_access_sessions%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_account public.gift_value_accounts%ROWTYPE;
  v_existing private.gift_redemption_top_up_quotes%ROWTYPE;
  v_available BIGINT;
  v_contribution BIGINT;
  v_shortfall BIGINT;
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_gift_id IS NULL OR p_recipient_user_id IS NULL
     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}$'
     OR p_idempotency_key IS NULL
     OR p_idempotency_key !~ '^[A-Za-z0-9:_-]{16,200}$'
     OR p_item_price_minor IS NULL OR p_item_price_minor <= 0
     OR p_item_snapshot IS NULL OR pg_catalog.jsonb_typeof(p_item_snapshot) <> 'object'
     OR pg_catalog.octet_length(p_item_snapshot::TEXT) > 12000
     OR (p_item_snapshot->>'retail_price_minor') IS DISTINCT FROM p_item_price_minor::TEXT
     OR p_expires_at IS NULL OR p_expires_at <= v_now
     OR p_expires_at > v_now + INTERVAL '15 minutes'
  THEN
    RAISE EXCEPTION 'Recipient shortfall quote request is invalid.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_idempotency_key, 0));

  SELECT * INTO v_existing
  FROM private.gift_redemption_top_up_quotes
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.gift_id <> p_gift_id
       OR v_existing.recipient_user_id <> p_recipient_user_id
       OR v_existing.item_price_minor <> p_item_price_minor
       OR v_existing.item_snapshot <> p_item_snapshot
    THEN
      RAISE EXCEPTION 'Quote idempotency key was already used with different terms.';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'quote_id', v_existing.id,
      'item_price_minor', v_existing.item_price_minor::TEXT,
      'gift_contribution_minor', v_existing.gift_contribution_minor::TEXT,
      'shortfall_minor', v_existing.shortfall_minor::TEXT,
      'currency_code', pg_catalog.btrim(v_existing.currency_code),
      'expires_at', v_existing.expires_at,
      'status', v_existing.status,
      'checkout_enabled', FALSE
    );
  END IF;

  SELECT * INTO v_session
  FROM public.gift_access_sessions
  WHERE gift_id = p_gift_id
    AND access_token_hash = p_access_token_hash
    AND session_scope = 'redemption'
    AND session_status = 'active'
    AND expires_at > v_now
    AND (recipient_user_id IS NULL OR recipient_user_id = p_recipient_user_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient redemption session is unavailable.';
  END IF;

  UPDATE public.gift_access_sessions
  SET recipient_user_id = p_recipient_user_id,
      last_used_at = v_now
  WHERE id = v_session.id;

  SELECT * INTO v_gift
  FROM public.digital_gifts
  WHERE id = p_gift_id
  FOR UPDATE;

  IF NOT FOUND OR v_gift.status NOT IN ('opened','partially_redeemed')
     OR (v_gift.expires_at IS NOT NULL AND v_gift.expires_at <= v_now)
  THEN
    RAISE EXCEPTION 'Gift is unavailable for redemption.';
  END IF;

  SELECT * INTO v_account
  FROM public.gift_value_accounts
  WHERE gift_id = p_gift_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_account.currency_code <> v_gift.currency_code THEN
    RAISE EXCEPTION 'Gift value account is unavailable.';
  END IF;

  v_available := v_account.balance_minor - v_account.reserved_balance_minor;
  IF v_available <= 0 OR v_available >= p_item_price_minor THEN
    RAISE EXCEPTION 'A recipient top-up quote is not required for this amount.';
  END IF;

  v_contribution := v_available;
  v_shortfall := p_item_price_minor - v_contribution;

  INSERT INTO private.gift_redemption_top_up_quotes (
    gift_id, authorization_session_id, idempotency_key, currency_code,
    item_price_minor, gift_contribution_minor, shortfall_minor,
    item_snapshot, recipient_user_id, status, expires_at
  )
  VALUES (
    p_gift_id, v_session.id, p_idempotency_key, v_gift.currency_code,
    p_item_price_minor, v_contribution, v_shortfall,
    p_item_snapshot, p_recipient_user_id, 'quoted', p_expires_at
  )
  RETURNING * INTO v_quote;

  RETURN pg_catalog.jsonb_build_object(
    'quote_id', v_quote.id,
    'item_price_minor', v_quote.item_price_minor::TEXT,
    'gift_contribution_minor', v_quote.gift_contribution_minor::TEXT,
    'shortfall_minor', v_quote.shortfall_minor::TEXT,
    'currency_code', pg_catalog.btrim(v_quote.currency_code),
    'expires_at', v_quote.expires_at,
    'status', v_quote.status,
    'checkout_enabled', FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_recipient_redemption_top_up_quote(UUID,TEXT,UUID,TEXT,BIGINT,JSONB,TIMESTAMPTZ)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_recipient_redemption_top_up_quote(UUID,TEXT,UUID,TEXT,BIGINT,JSONB,TIMESTAMPTZ)
TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
  THEN RAISE EXCEPTION 'Recipient quote RPC permissions are unsafe.'; END IF;
END;
$verify$;

COMMENT ON FUNCTION public.create_recipient_redemption_top_up_quote(UUID,TEXT,UUID,TEXT,BIGINT,JSONB,TIMESTAMPTZ) IS
'Creates an immutable shortfall quote from a live gift account balance, binds the redemption session to the authenticated recipient, and never creates a payment or enables checkout.';
COMMIT;
