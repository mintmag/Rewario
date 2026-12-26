-- REWARIO STAGE 9.5 — EXPLICIT RECIPIENT APPROVAL / DECLINE FOR SHORTFALL QUOTES
-- This records consent only. It does not reserve an order or create a payment.
BEGIN;

CREATE OR REPLACE FUNCTION public.decide_recipient_redemption_top_up_quote(
  p_quote_id UUID,
  p_recipient_user_id UUID,
  p_access_token_hash TEXT,
  p_decision TEXT,
  p_approval_terms_snapshot JSONB DEFAULT NULL,
  p_approval_terms_sha256 TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_quote private.gift_redemption_top_up_quotes%ROWTYPE;
  v_session public.gift_access_sessions%ROWTYPE;
  v_terms JSONB;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_quote_id IS NULL OR p_recipient_user_id IS NULL
     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}$'
     OR p_decision IS NULL
     OR p_decision NOT IN ('preview','approve','decline')
  THEN
    RAISE EXCEPTION 'Recipient quote decision request is invalid.';
  END IF;

  SELECT * INTO v_quote
  FROM private.gift_redemption_top_up_quotes
  WHERE id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND OR v_quote.recipient_user_id <> p_recipient_user_id THEN
    RAISE EXCEPTION 'Recipient quote is unavailable.';
  END IF;

  SELECT * INTO v_session
  FROM public.gift_access_sessions
  WHERE id = v_quote.authorization_session_id
    AND gift_id = v_quote.gift_id
    AND access_token_hash = p_access_token_hash
    AND session_scope = 'redemption'
    AND session_status = 'active'
    AND expires_at > v_now
    AND recipient_user_id = p_recipient_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient redemption session is unavailable.';
  END IF;

  IF v_quote.expires_at <= v_now THEN
    IF v_quote.status = 'quoted' THEN
      UPDATE private.gift_redemption_top_up_quotes
      SET status = 'expired', updated_at = v_now
      WHERE id = v_quote.id;
    END IF;
    RAISE EXCEPTION 'Recipient quote has expired.';
  END IF;

  v_terms := pg_catalog.jsonb_build_object(
    'quote_id', v_quote.id,
    'gift_id', v_quote.gift_id,
    'item', v_quote.item_snapshot,
    'item_price_minor', v_quote.item_price_minor::TEXT,
    'gift_contribution_minor', v_quote.gift_contribution_minor::TEXT,
    'shortfall_minor', v_quote.shortfall_minor::TEXT,
    'currency_code', pg_catalog.btrim(v_quote.currency_code),
    'expires_at', v_quote.expires_at,
    'consent_text', 'I approve the exact additional payment shown above for this item. I understand that the gift contribution and additional payment together cover the stated item price, that no payment is taken by this approval alone, and that the item, merchant, variant and price must not be substituted.'
  );

  IF p_decision = 'preview' THEN
    RETURN pg_catalog.jsonb_build_object(
      'quote_id', v_quote.id,
      'status', v_quote.status,
      'terms', v_terms,
      'checkout_enabled', FALSE,
      'payment_taken', FALSE,
      'redemption_reserved', FALSE
    );
  END IF;

  IF p_decision = 'decline' THEN
    IF v_quote.status = 'declined' THEN
      RETURN pg_catalog.jsonb_build_object('quote_id',v_quote.id,'status','declined','replayed',TRUE,
        'checkout_enabled',FALSE,'payment_taken',FALSE,'redemption_reserved',FALSE);
    END IF;
    IF v_quote.status <> 'quoted' THEN
      RAISE EXCEPTION 'Recipient quote can no longer be declined.';
    END IF;
    UPDATE private.gift_redemption_top_up_quotes
    SET status = 'declined', recipient_declined_at = v_now, updated_at = v_now
    WHERE id = v_quote.id;
    RETURN pg_catalog.jsonb_build_object('quote_id',v_quote.id,'status','declined','replayed',FALSE,
      'checkout_enabled',FALSE,'payment_taken',FALSE,'redemption_reserved',FALSE);
  END IF;

  IF v_quote.status = 'approved'
     AND v_quote.recipient_approved_user_id = p_recipient_user_id
     AND v_quote.approval_terms_snapshot = v_terms
     AND v_quote.approval_terms_sha256 = p_approval_terms_sha256
  THEN
    RETURN pg_catalog.jsonb_build_object('quote_id',v_quote.id,'status','approved','terms',v_terms,
      'approval_terms_sha256',v_quote.approval_terms_sha256,'replayed',TRUE,
      'checkout_enabled',FALSE,'payment_taken',FALSE,'redemption_reserved',FALSE);
  END IF;

  IF v_quote.status <> 'quoted'
     OR p_approval_terms_snapshot IS DISTINCT FROM v_terms
     OR p_approval_terms_sha256 IS NULL
     OR p_approval_terms_sha256 !~ '^[a-f0-9]{64}$'
  THEN
    RAISE EXCEPTION 'Recipient approval terms are invalid or the quote is no longer available.';
  END IF;

  UPDATE private.gift_redemption_top_up_quotes
  SET status = 'approved',
      recipient_approved_at = v_now,
      recipient_approved_user_id = p_recipient_user_id,
      approval_terms_snapshot = v_terms,
      approval_terms_sha256 = p_approval_terms_sha256,
      updated_at = v_now
  WHERE id = v_quote.id;

  RETURN pg_catalog.jsonb_build_object(
    'quote_id',v_quote.id,'status','approved','terms',v_terms,
    'approval_terms_sha256',p_approval_terms_sha256,'replayed',FALSE,
    'checkout_enabled',FALSE,'payment_taken',FALSE,'redemption_reserved',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.decide_recipient_redemption_top_up_quote(UUID,UUID,TEXT,TEXT,JSONB,TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_recipient_redemption_top_up_quote(UUID,UUID,TEXT,TEXT,JSONB,TEXT)
TO service_role;

COMMENT ON FUNCTION public.decide_recipient_redemption_top_up_quote(UUID,UUID,TEXT,TEXT,JSONB,TEXT) IS
'Previews, records explicit recipient approval, or records decline for a live shortfall quote bound to the authenticated recipient and active redemption session. Approval alone never initiates payment or reserves redemption.';

DO $verify$
BEGIN
  IF has_function_privilege('anon','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Recipient quote decision RPC execution boundary is unsafe.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) THEN RAISE EXCEPTION 'Recipient quote decision RPC is missing SECURITY DEFINER or empty search_path.'; END IF;
END;
$verify$;

COMMIT;
