-- REWARIO
-- STAGE 9.5.101
-- EXPLICIT PAYMENT EVENT RETRY EXHAUSTION AND AUDITED MANUAL RECOVERY
--
-- Exhausted webhook events stop automatic retries. A trusted server-side
-- operator may explicitly requeue one only with an identified admin and reason.

BEGIN;

ALTER TABLE public.payment_events
  DROP CONSTRAINT IF EXISTS payment_event_processing_status_valid;

ALTER TABLE public.payment_events
  ADD CONSTRAINT payment_event_processing_status_valid
  CHECK (
    processing_status IN (
      'recorded',
      'processing',
      'processed',
      'ignored',
      'failed',
      'exhausted'
    )
  );

CREATE OR REPLACE FUNCTION private.enforce_payment_event_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.processing_status IS NOT DISTINCT FROM OLD.processing_status THEN
    RETURN NEW;
  END IF;

  IF OLD.processing_status = 'recorded'
     AND NEW.processing_status IN ('processing', 'ignored', 'failed') THEN
    RETURN NEW;
  END IF;

  IF OLD.processing_status = 'processing'
     AND NEW.processing_status IN ('processed', 'ignored', 'failed', 'exhausted') THEN
    RETURN NEW;
  END IF;

  IF OLD.processing_status = 'failed'
     AND NEW.processing_status IN ('processing', 'exhausted') THEN
    RETURN NEW;
  END IF;

  IF OLD.processing_status = 'exhausted'
     AND NEW.processing_status = 'failed' THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'Invalid payment event transition: % -> %.',
    OLD.processing_status,
    NEW.processing_status;
END;
$function$;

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

  -- Convert a final failed attempt or expired final lease into a durable
  -- exhausted state. This update and the claim below are one transaction.
  UPDATE public.payment_events AS e
     SET processing_status = 'exhausted',
         last_attempt_finished_at = v_now,
         processing_lease_expires_at = NULL,
         processing_claim_token = NULL
   WHERE e.id = p_event_id
     AND e.processing_attempt >= p_max_attempts
     AND (
       e.processing_status = 'failed'
       OR (
         e.processing_status = 'processing'
         AND e.processing_lease_expires_at IS NOT NULL
         AND e.processing_lease_expires_at <= v_now
       )
     );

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

CREATE OR REPLACE FUNCTION public.requeue_exhausted_payment_event(
  p_event_id UUID,
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_event public.payment_events%ROWTYPE;
  v_updated_id UUID;
BEGIN
  IF p_event_id IS NULL OR p_admin_user_id IS NULL
     OR p_admin_role_snapshot IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_admin_role_snapshot)) = 0
     OR p_reason IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 20
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) > 1000
  THEN
    RAISE EXCEPTION 'A payment event, admin identity, role and 20-1000 character reason are required';
  END IF;

  SELECT e.*
    INTO v_event
    FROM public.payment_events AS e
   WHERE e.id = p_event_id
   FOR UPDATE;

  IF NOT FOUND OR v_event.processing_status <> 'exhausted' THEN
    RETURN FALSE;
  END IF;

  UPDATE public.payment_events AS e
     SET processing_status = 'failed',
         processing_started_at = NULL,
         processing_lease_expires_at = NULL,
         processing_claim_token = NULL,
         last_attempt_finished_at = pg_catalog.clock_timestamp()
   WHERE e.id = p_event_id
     AND e.processing_status = 'exhausted'
  RETURNING e.id INTO v_updated_id;

  IF v_updated_id IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM public.append_audit_log(
    p_event_category := 'financial',
    p_action := 'payment_event.manual_retry_authorized',
    p_actor_type := 'admin',
    p_actor_user_id := p_admin_user_id,
    p_actor_role_snapshot := p_admin_role_snapshot,
    p_target_type := 'payment_event',
    p_target_id := p_event_id::TEXT,
    p_related_entity_type := 'payment_transaction',
    p_related_entity_id := v_event.transaction_id::TEXT,
    p_result := 'success',
    p_action_description := 'An exhausted provider payment event was manually requeued.',
    p_metadata := pg_catalog.jsonb_build_object(
      'reason', pg_catalog.btrim(p_reason),
      'previous_attempt_count', v_event.processing_attempt
    )
  );

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.requeue_exhausted_payment_event(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.requeue_exhausted_payment_event(UUID, UUID, TEXT, TEXT)
  TO service_role;

DO $$
BEGIN
  IF NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'anon',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.requeue_exhausted_payment_event(uuid,uuid,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Manual payment event recovery RPC has incorrect execution privileges';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'requeue_exhausted_payment_event'
      AND p.prosecdef = TRUE
      AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Manual payment event recovery RPC must be SECURITY DEFINER with empty search_path';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.requeue_exhausted_payment_event(UUID, UUID, TEXT, TEXT) IS
'Service-role-only manual recovery for exhausted payment events. Requires an admin identity, role snapshot and reason; appends an immutable financial audit record in the same transaction.';

COMMIT;
