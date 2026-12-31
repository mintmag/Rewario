-- REWARIO
-- STAGE 9.5.100
-- FENCED PAYMENT WEBHOOK EVENT LEASES
--
-- Database-clock leases and claim-token fencing prevent stale webhook workers
-- from completing or failing an event after another worker has reclaimed it.

BEGIN;

ALTER TABLE public.payment_events
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processing_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processing_attempt INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS processing_claim_token UUID,
  ADD COLUMN IF NOT EXISTS last_attempt_finished_at TIMESTAMPTZ;

ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_events_processing_attempt_nonnegative;

ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_events_processing_attempt_nonnegative
  CHECK (processing_attempt >= 0);

CREATE INDEX IF NOT EXISTS idx_payment_events_expired_processing_lease
  ON public.payment_events (processing_lease_expires_at, received_at)
  WHERE processing_status = 'processing'
    AND processing_lease_expires_at IS NOT NULL;

COMMENT ON COLUMN public.payment_events.processing_claim_token IS
  'Secret worker claim token. Never expose in webhook responses or logs.';
COMMENT ON COLUMN public.payment_events.processing_lease_expires_at IS
  'Database-clock expiry for the current processing claim.';
COMMENT ON COLUMN public.payment_events.last_attempt_finished_at IS
  'Completion time of the most recent failed processing attempt; distinct from processed_at.';

CREATE OR REPLACE FUNCTION public.claim_payment_event(
  p_event_id UUID,
  p_claim_token UUID,
  p_lease_seconds INTEGER,
  p_max_attempts INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_claimed_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_event_id IS NULL OR p_claim_token IS NULL
     OR p_lease_seconds IS NULL OR p_lease_seconds < 15 OR p_lease_seconds > 900
     OR p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 20
  THEN
    RAISE EXCEPTION 'Invalid payment event claim parameters';
  END IF;

  UPDATE public.payment_events AS e
     SET processing_status = 'processing',
         processing_started_at = v_now,
         processing_lease_expires_at =
           v_now + pg_catalog.make_interval(secs => p_lease_seconds),
         processing_attempt = e.processing_attempt + 1,
         processing_claim_token = p_claim_token
   WHERE e.id = p_event_id
     AND e.processing_attempt < p_max_attempts
     AND (
       e.processing_status IN ('recorded', 'failed')
       OR (
         e.processing_status = 'processing'
         AND e.processing_lease_expires_at IS NOT NULL
         AND e.processing_lease_expires_at <= v_now
       )
     )
  RETURNING e.id INTO v_claimed_id;

  RETURN v_claimed_id IS NOT NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_payment_event(
  p_event_id UUID,
  p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_updated_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_event_id IS NULL OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'Payment event identity and claim token are required';
  END IF;

  UPDATE public.payment_events AS e
     SET processing_status = 'processed',
         processed_at = v_now,
         last_attempt_finished_at = v_now,
         processing_lease_expires_at = NULL,
         processing_claim_token = NULL
   WHERE e.id = p_event_id
     AND e.processing_status = 'processing'
     AND e.processing_claim_token = p_claim_token
     AND e.processing_lease_expires_at > v_now
  RETURNING e.id INTO v_updated_id;

  RETURN v_updated_id IS NOT NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fail_payment_event(
  p_event_id UUID,
  p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_updated_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_event_id IS NULL OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'Payment event identity and claim token are required';
  END IF;

  UPDATE public.payment_events AS e
     SET processing_status = 'failed',
         last_attempt_finished_at = v_now,
         processing_lease_expires_at = NULL,
         processing_claim_token = NULL
   WHERE e.id = p_event_id
     AND e.processing_status = 'processing'
     AND e.processing_claim_token = p_claim_token
     AND e.processing_lease_expires_at > v_now
  RETURNING e.id INTO v_updated_id;

  RETURN v_updated_id IS NOT NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_payment_event(UUID, UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_payment_event(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_payment_event(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.claim_payment_event(UUID, UUID, INTEGER, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_payment_event(UUID, UUID)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_payment_event(UUID, UUID)
  TO service_role;

DO $$
BEGIN
  IF NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.complete_payment_event(uuid,uuid)',
    'EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.fail_payment_event(uuid,uuid)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'service_role is missing payment event lifecycle RPC access';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.claim_payment_event(uuid,uuid,integer,integer)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'anon',
    'public.complete_payment_event(uuid,uuid)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.complete_payment_event(uuid,uuid)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'anon',
    'public.fail_payment_event(uuid,uuid)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.fail_payment_event(uuid,uuid)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Untrusted roles can execute payment event lifecycle RPCs';
  END IF;
END;
$$;

COMMIT;
