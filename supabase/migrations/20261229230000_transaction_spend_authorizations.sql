-- Rewario short-lived, transaction-bound spending authorisations.
-- Tokens are issued only after server-side PIN verification and consumed
-- atomically with the existing VTU credit reservation.
BEGIN;

CREATE TABLE IF NOT EXISTS public.transaction_spend_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  intent_type TEXT NOT NULL CHECK (intent_type IN ('vtu_purchase')),
  intent_hash TEXT NOT NULL CHECK (intent_hash ~ '^[a-f0-9]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  consumed_idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);
CREATE INDEX IF NOT EXISTS transaction_spend_authorizations_user_created_idx
  ON public.transaction_spend_authorizations(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS transaction_spend_authorizations_expiry_idx
  ON public.transaction_spend_authorizations(expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE public.transaction_spend_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_spend_authorizations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.transaction_spend_authorizations TO service_role;

CREATE OR REPLACE FUNCTION public.issue_transaction_spend_authorization(
  p_user_id UUID,
  p_token_hash TEXT,
  p_intent_type TEXT,
  p_intent_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id UUID;
  v_expires TIMESTAMPTZ;
BEGIN
  IF p_user_id IS NULL OR p_token_hash IS NULL OR p_intent_hash IS NULL OR p_intent_type IS NULL
    OR p_token_hash !~ '^[a-f0-9]{64}$'
    OR p_intent_hash !~ '^[a-f0-9]{64}$'
    OR p_intent_type <> 'vtu_purchase' THEN
    RAISE EXCEPTION 'Invalid transaction authorisation request.';
  END IF;

  v_expires := now() + interval '5 minutes';
  INSERT INTO public.transaction_spend_authorizations(
    user_id,token_hash,intent_type,intent_hash,expires_at
  ) VALUES (
    p_user_id,p_token_hash,p_intent_type,p_intent_hash,v_expires
  ) RETURNING id INTO v_id;

  RETURN jsonb_build_object('authorization_id',v_id,'expires_at',v_expires);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_authorized_vtu_purchase(
  p_user_id UUID,
  p_authorization_token_hash TEXT,
  p_intent_hash TEXT,
  p_service_type TEXT,
  p_network_code TEXT,
  p_recipient_phone TEXT,
  p_amount_minor BIGINT,
  p_product_code TEXT,
  p_provider_request_id TEXT,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_authorization public.transaction_spend_authorizations%ROWTYPE;
  v_account public.credit_accounts%ROWTYPE;
  v_result JSONB;
BEGIN
  IF p_user_id IS NULL OR p_authorization_token_hash IS NULL OR p_intent_hash IS NULL
    OR p_authorization_token_hash !~ '^[a-f0-9]{64}$'
    OR p_intent_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'A valid transaction authorisation is required.';
  END IF;

  SELECT * INTO v_authorization
  FROM public.transaction_spend_authorizations
  WHERE user_id = p_user_id
    AND token_hash = p_authorization_token_hash
    AND intent_type = 'vtu_purchase'
  FOR UPDATE;

  IF NOT FOUND
    OR v_authorization.intent_hash <> p_intent_hash
    OR (v_authorization.consumed_at IS NULL AND v_authorization.expires_at <= now()) THEN
    RAISE EXCEPTION 'Transaction authorisation is invalid, expired or does not match this purchase.';
  END IF;

  -- A lost HTTP response may cause a retry. Permit only the exact same
  -- idempotency key and matching already-created VTU transaction.
  IF v_authorization.consumed_at IS NOT NULL THEN
    IF v_authorization.consumed_idempotency_key IS DISTINCT FROM p_idempotency_key THEN
      RAISE EXCEPTION 'Transaction authorisation has already been used.';
    END IF;
    SELECT jsonb_build_object(
      'transaction_id',t.id,'request_id',t.provider_request_id,
      'status',t.status,'amount_minor',t.amount_minor,'replayed',true
    ) INTO v_result
    FROM public.vtu_transactions AS t
    WHERE t.user_id = p_user_id
      AND t.idempotency_key = p_idempotency_key
      AND t.service_type = p_service_type
      AND t.network_code = p_network_code
      AND t.recipient_phone = p_recipient_phone
      AND t.amount_minor = p_amount_minor
      AND t.product_code IS NOT DISTINCT FROM p_product_code;
    IF v_result IS NULL THEN
      RAISE EXCEPTION 'The original authorised purchase could not be reconciled.';
    END IF;
    RETURN v_result;
  END IF;

  -- Lock the exact Rewario Credit account before authorisation consumption.
  -- An insufficient-balance result consumes the approval but does not debit,
  -- forcing a fresh PIN confirmation after the customer adds funds.
  SELECT * INTO v_account
  FROM public.credit_accounts
  WHERE user_id = p_user_id
    AND account_type = 'general'
    AND currency_code = 'NGN'
    AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_account.available_balance_minor < p_amount_minor THEN
    UPDATE public.transaction_spend_authorizations
    SET consumed_at = now(), consumed_idempotency_key = p_idempotency_key
    WHERE id = v_authorization.id AND consumed_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Transaction authorisation has already been used.';
    END IF;
    RETURN jsonb_build_object(
      'insufficient_balance',true,
      'status','not_reserved',
      'replayed',false
    );
  END IF;

  UPDATE public.transaction_spend_authorizations
  SET consumed_at = now(), consumed_idempotency_key = p_idempotency_key
  WHERE id = v_authorization.id
    AND consumed_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction authorisation has already been used.';
  END IF;

  -- Existing reservation and ledger debit run in this same database
  -- transaction. Any failure rolls back token consumption as well.
  v_result := public.reserve_vtu_purchase(
    p_user_id,p_service_type,p_network_code,p_recipient_phone,
    p_amount_minor,p_product_code,p_provider_request_id,p_idempotency_key
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_transaction_spend_authorization(UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.reserve_authorized_vtu_purchase(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_transaction_spend_authorization(UUID,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_authorized_vtu_purchase(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.transaction_spend_authorizations IS
'Private, five-minute, one-use approvals bound to a canonical server-verified purchase intent.';

COMMIT;
