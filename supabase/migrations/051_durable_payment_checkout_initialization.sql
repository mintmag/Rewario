-- REWARIO
-- STAGE 9.5.102
-- DURABLE, FENCED PROVIDER CHECKOUT INITIALIZATION
--
-- An expired initialization lease is ambiguous, never permission to initialize
-- the provider a second time. The hosted URL and state are persisted together.

BEGIN;

CREATE TABLE private.payment_checkout_initializations (
  payment_id UUID PRIMARY KEY
    REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,
  provider_code TEXT NOT NULL
    CHECK (provider_code IN ('paystack', 'flutterwave')),
  provider_reference TEXT NOT NULL
    CHECK (pg_catalog.length(pg_catalog.btrim(provider_reference)) BETWEEN 8 AND 100),
  initialization_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (initialization_status IN ('not_started', 'initializing', 'ready', 'unknown', 'rejected')),
  claim_token UUID,
  lease_expires_at TIMESTAMPTZ,
  checkout_url TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 20),
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  ready_at TIMESTAMPTZ,
  CONSTRAINT payment_checkout_initializations_state_consistent CHECK (
    (initialization_status = 'not_started'
      AND claim_token IS NULL AND lease_expires_at IS NULL AND checkout_url IS NULL)
    OR
    (initialization_status = 'initializing'
      AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL AND checkout_url IS NULL)
    OR
    (initialization_status = 'ready'
      AND claim_token IS NULL AND lease_expires_at IS NULL AND checkout_url IS NOT NULL
      AND ready_at IS NOT NULL)
    OR
    (initialization_status IN ('unknown', 'rejected')
      AND claim_token IS NULL AND lease_expires_at IS NULL AND checkout_url IS NULL)
  )
);

ALTER TABLE private.payment_checkout_initializations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.payment_checkout_initializations FROM PUBLIC, anon, authenticated, service_role;

-- Existing valid hosted URLs are adopted as ready. Invalid/unknown metadata is
-- deliberately not trusted and remains not_started for a single guarded claim.
INSERT INTO private.payment_checkout_initializations (
  payment_id, provider_code, provider_reference,
  initialization_status, checkout_url, ready_at
)
SELECT
  p.id,
  pp.provider_code,
  COALESCE(p.provider_reference, p.merchant_reference),
  CASE
    WHEN pp.provider_code = 'paystack'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.paystack\.com/[^[:space:]]+$'
      THEN 'ready'
    WHEN pp.provider_code = 'flutterwave'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.flutterwave\.com/v3/hosted/pay/[^[:space:]]+$'
      THEN 'ready'
    ELSE 'not_started'
  END,
  CASE
    WHEN pp.provider_code = 'paystack'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.paystack\.com/[^[:space:]]+$'
      THEN p.provider_response_summary->>'checkout_url'
    WHEN pp.provider_code = 'flutterwave'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.flutterwave\.com/v3/hosted/pay/[^[:space:]]+$'
      THEN p.provider_response_summary->>'checkout_url'
    ELSE NULL
  END,
  CASE
    WHEN pp.provider_code = 'paystack'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.paystack\.com/[^[:space:]]+$'
      THEN p.updated_at
    WHEN pp.provider_code = 'flutterwave'
      AND p.provider_response_summary->>'checkout_url'
        ~ '^https://checkout\.flutterwave\.com/v3/hosted/pay/[^[:space:]]+$'
      THEN p.updated_at
    ELSE NULL
  END
FROM public.payment_transactions AS p
JOIN public.payment_providers AS pp ON pp.id = p.provider_id
WHERE p.payment_purpose = 'gift_purchase'
  AND p.status IN ('created', 'pending', 'processing')
  AND pp.provider_code IN ('paystack', 'flutterwave')
ON CONFLICT (payment_id) DO NOTHING;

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
     AND p.payment_purpose = 'gift_purchase'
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

CREATE OR REPLACE FUNCTION public.complete_payment_checkout_initialization(
  p_payment_id UUID,
  p_claim_token UUID,
  p_checkout_url TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_provider_code TEXT;
  v_payment_provider_code TEXT;
  v_payment_status TEXT;
  v_provider_reference TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_payment_id IS NULL OR p_claim_token IS NULL
     OR p_checkout_url IS NULL OR pg_catalog.length(p_checkout_url) > 2048
  THEN
    RAISE EXCEPTION 'Invalid checkout initialization completion parameters';
  END IF;

  SELECT s.provider_code
    INTO v_provider_code
    FROM private.payment_checkout_initializations AS s
   WHERE s.payment_id = p_payment_id;

  IF v_provider_code IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Settlement/cancellation can race with the provider initialization call.
  -- Lock the payment and refuse to publish a checkout URL for a terminal row.
  SELECT p.status,
         COALESCE(p.provider_reference, p.merchant_reference),
         pp.provider_code
    INTO v_payment_status, v_provider_reference, v_payment_provider_code
    FROM public.payment_transactions AS p
    JOIN public.payment_providers AS pp ON pp.id = p.provider_id
   WHERE p.id = p_payment_id
   FOR UPDATE OF p;

  IF NOT FOUND
     OR v_payment_status NOT IN ('created', 'pending', 'processing')
     OR v_payment_provider_code IS DISTINCT FROM v_provider_code
  THEN
    RETURN FALSE;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.payment_checkout_initializations AS s
     WHERE s.payment_id = p_payment_id
       AND s.provider_reference IS DISTINCT FROM v_provider_reference
  ) THEN
    RETURN FALSE;
  END IF;

  IF (v_provider_code = 'paystack'
      AND p_checkout_url !~ '^https://checkout\.paystack\.com/[^[:space:]]+$')
     OR (v_provider_code = 'flutterwave'
      AND p_checkout_url !~ '^https://checkout\.flutterwave\.com/v3/hosted/pay/[^[:space:]]+$')
  THEN
    RAISE EXCEPTION 'Checkout URL does not match the assigned provider';
  END IF;

  UPDATE private.payment_checkout_initializations AS s
     SET initialization_status = 'ready',
         claim_token = NULL,
         lease_expires_at = NULL,
         checkout_url = p_checkout_url,
         ready_at = v_now,
         updated_at = v_now,
         last_error_code = NULL
   WHERE s.payment_id = p_payment_id
     AND s.initialization_status = 'initializing'
     AND s.claim_token = p_claim_token
     AND s.lease_expires_at > v_now;

  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_payment_checkout_initialization_unknown(
  p_payment_id UUID,
  p_claim_token UUID,
  p_error_code TEXT DEFAULT 'provider_initialization_ambiguous'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_payment_id IS NULL OR p_claim_token IS NULL
     OR p_error_code IS NULL
     OR p_error_code !~ '^[a-z][a-z0-9_]{2,79}$'
  THEN
    RAISE EXCEPTION 'Invalid ambiguous checkout initialization parameters';
  END IF;

  UPDATE private.payment_checkout_initializations AS s
     SET initialization_status = 'unknown',
         claim_token = NULL,
         lease_expires_at = NULL,
         checkout_url = NULL,
         updated_at = pg_catalog.clock_timestamp(),
         last_error_code = p_error_code
   WHERE s.payment_id = p_payment_id
     AND s.initialization_status = 'initializing'
     AND s.claim_token = p_claim_token;

  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_payment_checkout_initialization(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_payment_checkout_initialization(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mark_payment_checkout_initialization_unknown(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.claim_payment_checkout_initialization(UUID, UUID, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_payment_checkout_initialization(UUID, UUID, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_payment_checkout_initialization_unknown(UUID, UUID, TEXT)
  TO service_role;

DO $$
DECLARE
  v_function_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_function_count
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'claim_payment_checkout_initialization',
      'complete_payment_checkout_initialization',
      'mark_payment_checkout_initialization_unknown'
    )
    AND p.prosecdef = TRUE
    AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%';

  IF v_function_count <> 3 THEN
    RAISE EXCEPTION 'Checkout initialization RPCs must be SECURITY DEFINER with empty search_path';
  END IF;

  IF pg_catalog.has_function_privilege(
       'anon', 'public.claim_payment_checkout_initialization(uuid,uuid,integer)', 'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated', 'public.claim_payment_checkout_initialization(uuid,uuid,integer)', 'EXECUTE'
     )
     OR NOT pg_catalog.has_function_privilege(
       'service_role', 'public.claim_payment_checkout_initialization(uuid,uuid,integer)', 'EXECUTE'
     )
  THEN
    RAISE EXCEPTION 'Checkout initialization claim RPC has incorrect privileges';
  END IF;
END;
$$;

COMMENT ON TABLE private.payment_checkout_initializations IS
'Private durable checkout initialization state. Expired or ambiguous provider attempts become unknown and are never automatically initialized again.';

COMMIT;
