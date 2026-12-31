-- REWARIO — MIGRATION 108
-- Rewards fulfilment queue, fenced worker leases, retry and staff recovery.
BEGIN;

CREATE TABLE public.reward_redemption_fulfilment_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  redemption_id UUID NOT NULL UNIQUE
    REFERENCES public.reward_redemptions(id) ON DELETE RESTRICT,
  job_status TEXT NOT NULL DEFAULT 'queued'
    CHECK (job_status IN ('queued','processing','retry_wait','fulfilled','manual_review','cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 8),
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claim_token UUID,
  lease_expires_at TIMESTAMPTZ,
  provider_reference TEXT,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fulfilled_at TIMESTAMPTZ,
  CONSTRAINT reward_fulfilment_lease_state_valid CHECK (
    (job_status = 'processing' AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (job_status <> 'processing' AND claim_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT reward_fulfilment_provider_reference_valid CHECK (
    provider_reference IS NULL OR char_length(provider_reference) BETWEEN 1 AND 255
  ),
  CONSTRAINT reward_fulfilment_error_code_valid CHECK (
    last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{1,64}$'
  )
);
CREATE INDEX reward_redemption_fulfilment_claim_idx
  ON public.reward_redemption_fulfilment_jobs(job_status, available_at, created_at);

ALTER TABLE public.reward_redemption_fulfilment_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_redemption_fulfilment_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.reward_redemption_fulfilment_jobs TO service_role;

CREATE OR REPLACE FUNCTION public.approve_reward_redemption_for_fulfilment(
  p_redemption_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_redemption public.reward_redemptions%ROWTYPE;
  v_reservation public.reward_redemption_reservations%ROWTYPE;
  v_job public.reward_redemption_fulfilment_jobs%ROWTYPE;
BEGIN
  IF p_redemption_id IS NULL OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Rewards approval request';
  END IF;
  SELECT * INTO v_redemption FROM public.reward_redemptions
   WHERE id = p_redemption_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rewards redemption was not found'; END IF;

  IF v_redemption.redemption_status = 'approved' THEN
    SELECT * INTO v_job FROM public.reward_redemption_fulfilment_jobs
     WHERE redemption_id = v_redemption.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Approved redemption has no fulfilment job'; END IF;
    RETURN pg_catalog.jsonb_build_object('redemption_id',v_redemption.id,'job_id',v_job.id,'status',v_job.job_status,'replayed',TRUE);
  END IF;
  IF v_redemption.redemption_status <> 'points_reserved' THEN
    RAISE EXCEPTION 'Redemption is not awaiting approval';
  END IF;
  SELECT * INTO v_reservation FROM public.reward_redemption_reservations
   WHERE redemption_id = v_redemption.id FOR UPDATE;
  IF NOT FOUND OR v_reservation.reservation_status <> 'reserved' THEN
    RAISE EXCEPTION 'Rewards reservation is not available for fulfilment';
  END IF;

  INSERT INTO public.reward_redemption_fulfilment_jobs(redemption_id)
  VALUES (v_redemption.id) RETURNING * INTO v_job;
  UPDATE public.reward_redemptions
     SET redemption_status='approved', approved_at=pg_catalog.clock_timestamp(), updated_at=pg_catalog.clock_timestamp()
   WHERE id=v_redemption.id;
  INSERT INTO public.reward_redemption_events(redemption_id,event_type,actor_user_id,event_data)
  VALUES (v_redemption.id,'manual_review',p_actor_user_id,
    pg_catalog.jsonb_build_object('action','approved_for_fulfilment','job_id',v_job.id));
  RETURN pg_catalog.jsonb_build_object('redemption_id',v_redemption.id,'job_id',v_job.id,'status','queued','replayed',FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_reward_redemption_fulfilment_jobs(
  p_limit INTEGER DEFAULT 5
)
RETURNS SETOF public.reward_redemption_fulfilment_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_limit INTEGER := GREATEST(1,LEAST(COALESCE(p_limit,5),10));
BEGIN
  -- An expired lease at the attempt ceiling is not silently refunded:
  -- the provider outcome may be unknown, so it is isolated for staff review.
  WITH exhausted AS (
    UPDATE public.reward_redemption_fulfilment_jobs
       SET job_status='manual_review', claim_token=NULL, lease_expires_at=NULL,
           last_error_code='FULFILMENT_ATTEMPTS_EXHAUSTED', updated_at=pg_catalog.clock_timestamp()
     WHERE attempt_count >= 8
       AND ((job_status IN ('queued','retry_wait') AND available_at <= pg_catalog.clock_timestamp())
         OR (job_status='processing' AND lease_expires_at <= pg_catalog.clock_timestamp()))
     RETURNING redemption_id
  ), reset_redemptions AS (
    UPDATE public.reward_redemptions r
       SET redemption_status='approved', updated_at=pg_catalog.clock_timestamp()
      FROM exhausted e WHERE r.id=e.redemption_id AND r.redemption_status='processing'
     RETURNING r.id
  )
  INSERT INTO public.reward_redemption_events(redemption_id,event_type,event_data)
  SELECT id,'manual_review',pg_catalog.jsonb_build_object('reason','fulfilment_attempts_exhausted')
    FROM reset_redemptions;

  RETURN QUERY
  WITH candidates AS (
    SELECT j.id
      FROM public.reward_redemption_fulfilment_jobs j
      JOIN public.reward_redemptions r ON r.id=j.redemption_id
     WHERE j.attempt_count < 8
       AND ((j.job_status IN ('queued','retry_wait') AND j.available_at <= pg_catalog.clock_timestamp())
         OR (j.job_status='processing' AND j.lease_expires_at <= pg_catalog.clock_timestamp()))
       AND r.redemption_status IN ('approved','processing')
     ORDER BY j.available_at,j.created_at
     FOR UPDATE OF j SKIP LOCKED
     LIMIT v_limit
  ), claimed AS (
    UPDATE public.reward_redemption_fulfilment_jobs j
       SET job_status='processing', attempt_count=j.attempt_count+1,
           claim_token=gen_random_uuid(),
           lease_expires_at=pg_catalog.clock_timestamp()+INTERVAL '5 minutes',
           last_error_code=NULL, updated_at=pg_catalog.clock_timestamp()
      FROM candidates c WHERE j.id=c.id
    RETURNING j.*
  ), moved_redemptions AS (
    UPDATE public.reward_redemptions r
       SET redemption_status='processing', updated_at=pg_catalog.clock_timestamp()
      FROM claimed c WHERE r.id=c.redemption_id
    RETURNING r.id
  )
  SELECT c.* FROM claimed c
   JOIN moved_redemptions m ON m.id=c.redemption_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_reward_redemption_fulfilment_job(
  p_job_id UUID,
  p_claim_token UUID,
  p_outcome TEXT,
  p_provider_reference TEXT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_job public.reward_redemption_fulfilment_jobs%ROWTYPE;
  v_redemption public.reward_redemptions%ROWTYPE;
  v_reservation public.reward_redemption_reservations%ROWTYPE;
  v_error TEXT;
  v_next_at TIMESTAMPTZ;
BEGIN
  IF p_job_id IS NULL OR p_claim_token IS NULL OR p_outcome IS NULL
     OR p_outcome NOT IN ('fulfilled','retry','failed','manual_review') THEN
    RAISE EXCEPTION 'Invalid Rewards fulfilment completion request';
  END IF;
  IF p_provider_reference IS NOT NULL AND char_length(p_provider_reference) NOT BETWEEN 1 AND 255 THEN
    RAISE EXCEPTION 'Provider reference is invalid';
  END IF;
  v_error := NULLIF(pg_catalog.upper(pg_catalog.btrim(p_error_code)),'');
  IF v_error IS NOT NULL AND v_error !~ '^[A-Z0-9_]{1,64}$' THEN
    RAISE EXCEPTION 'Rewards fulfilment error code is invalid';
  END IF;

  SELECT * INTO v_job FROM public.reward_redemption_fulfilment_jobs
   WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.job_status <> 'processing'
     OR v_job.claim_token IS DISTINCT FROM p_claim_token
     OR v_job.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Rewards fulfilment lease is no longer valid';
  END IF;
  SELECT * INTO v_redemption FROM public.reward_redemptions
   WHERE id=v_job.redemption_id FOR UPDATE;
  IF NOT FOUND OR v_redemption.redemption_status <> 'processing' THEN
    RAISE EXCEPTION 'Rewards redemption is not in processing state';
  END IF;

  IF p_outcome='fulfilled' THEN
    IF p_provider_reference IS NULL THEN RAISE EXCEPTION 'Provider confirmation reference is required'; END IF;
    SELECT * INTO v_reservation FROM public.reward_redemption_reservations
     WHERE redemption_id=v_redemption.id FOR UPDATE;
    IF NOT FOUND OR v_reservation.reservation_status <> 'reserved' THEN
      RAISE EXCEPTION 'Rewards stock reservation is not consumable';
    END IF;
    UPDATE public.reward_redemption_reservations
       SET reservation_status='consumed', consumed_at=pg_catalog.clock_timestamp(), updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_reservation.id;
    UPDATE public.reward_redemptions
       SET redemption_status='fulfilled', fulfilment_reference=p_provider_reference,
           fulfilled_at=pg_catalog.clock_timestamp(), updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_redemption.id;
    UPDATE public.reward_redemption_fulfilment_jobs
       SET job_status='fulfilled', provider_reference=p_provider_reference,
           claim_token=NULL, lease_expires_at=NULL, fulfilled_at=pg_catalog.clock_timestamp(),
           updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_job.id;
    INSERT INTO public.reward_redemption_events(redemption_id,event_type,event_data)
    VALUES (v_redemption.id,'fulfilment_completed',
      pg_catalog.jsonb_build_object('job_id',v_job.id,'provider_reference',p_provider_reference,'attempt_count',v_job.attempt_count));
    RETURN pg_catalog.jsonb_build_object('job_id',v_job.id,'status','fulfilled','redemption_id',v_redemption.id);
  END IF;

  IF p_outcome='retry' AND v_job.attempt_count < 8 THEN
    v_next_at := pg_catalog.clock_timestamp() + pg_catalog.make_interval(
      secs => LEAST(3600,(30 * pg_catalog.power(2,GREATEST(v_job.attempt_count-1,0)))::INTEGER));
    UPDATE public.reward_redemption_fulfilment_jobs
       SET job_status='retry_wait', available_at=v_next_at, claim_token=NULL,
           lease_expires_at=NULL, last_error_code=COALESCE(v_error,'PROVIDER_TEMPORARY_FAILURE'),
           updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_job.id;
    UPDATE public.reward_redemptions SET redemption_status='approved', updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_redemption.id;
    INSERT INTO public.reward_redemption_events(redemption_id,event_type,event_data)
    VALUES (v_redemption.id,'fulfilment_failed',
      pg_catalog.jsonb_build_object('job_id',v_job.id,'retry_at',v_next_at,'error_code',COALESCE(v_error,'PROVIDER_TEMPORARY_FAILURE')));
    RETURN pg_catalog.jsonb_build_object('job_id',v_job.id,'status','retry_wait','retry_at',v_next_at);
  END IF;

  -- A failed/ambiguous provider response is never auto-refunded. It is
  -- quarantined for staff reconciliation before any compensating ledger entry.
  UPDATE public.reward_redemption_fulfilment_jobs
     SET job_status='manual_review', claim_token=NULL, lease_expires_at=NULL,
         last_error_code=COALESCE(v_error,CASE WHEN p_outcome='failed' THEN 'PROVIDER_FAILURE_REQUIRES_REVIEW' ELSE 'MANUAL_REVIEW_REQUESTED' END),
         updated_at=pg_catalog.clock_timestamp()
   WHERE id=v_job.id;
  UPDATE public.reward_redemptions SET redemption_status='approved', updated_at=pg_catalog.clock_timestamp()
   WHERE id=v_redemption.id;
  INSERT INTO public.reward_redemption_events(redemption_id,event_type,event_data)
  VALUES (v_redemption.id,'manual_review',
    pg_catalog.jsonb_build_object('job_id',v_job.id,'outcome',p_outcome,'error_code',COALESCE(v_error,'REQUIRES_RECONCILIATION')));
  RETURN pg_catalog.jsonb_build_object('job_id',v_job.id,'status','manual_review','redemption_id',v_redemption.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_reward_redemption_fulfilment_review(
  p_job_id UUID,
  p_actor_user_id UUID,
  p_resolution TEXT,
  p_error_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_job public.reward_redemption_fulfilment_jobs%ROWTYPE;
  v_redemption public.reward_redemptions%ROWTYPE;
  v_result JSONB;
  v_error TEXT;
BEGIN
  IF p_job_id IS NULL OR p_actor_user_id IS NULL OR p_resolution IS NULL OR p_resolution NOT IN ('retry','cancel') THEN
    RAISE EXCEPTION 'Invalid Rewards fulfilment review resolution';
  END IF;
  v_error := NULLIF(pg_catalog.upper(pg_catalog.btrim(p_error_code)),'');
  IF v_error IS NOT NULL AND v_error !~ '^[A-Z0-9_]{1,64}$' THEN
    RAISE EXCEPTION 'Rewards review error code is invalid';
  END IF;
  SELECT * INTO v_job FROM public.reward_redemption_fulfilment_jobs
   WHERE id=p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.job_status <> 'manual_review' THEN
    RAISE EXCEPTION 'Rewards fulfilment job is not awaiting review';
  END IF;
  SELECT * INTO v_redemption FROM public.reward_redemptions
   WHERE id=v_job.redemption_id FOR UPDATE;
  IF NOT FOUND OR v_redemption.redemption_status <> 'approved' THEN
    RAISE EXCEPTION 'Rewards redemption cannot be resolved from its current state';
  END IF;

  IF p_resolution='retry' THEN
    UPDATE public.reward_redemption_fulfilment_jobs
       SET job_status='queued', available_at=pg_catalog.clock_timestamp(),
           last_error_code=NULL, updated_at=pg_catalog.clock_timestamp()
     WHERE id=v_job.id;
    INSERT INTO public.reward_redemption_events(redemption_id,event_type,actor_user_id,event_data)
    VALUES (v_redemption.id,'manual_review',p_actor_user_id,
      pg_catalog.jsonb_build_object('action','staff_retry','job_id',v_job.id,'prior_error_code',v_job.last_error_code));
    RETURN pg_catalog.jsonb_build_object('job_id',v_job.id,'status','queued');
  END IF;

  -- Restore a cancellable state, then use the established atomic cancellation
  -- RPC so the refund ledger and finite stock release remain one transaction.
  UPDATE public.reward_redemptions SET redemption_status='approved', updated_at=pg_catalog.clock_timestamp()
   WHERE id=v_redemption.id;
  v_result := public.cancel_reward_redemption_atomic(v_redemption.user_id,v_redemption.id);
  UPDATE public.reward_redemption_fulfilment_jobs
     SET job_status='cancelled', last_error_code=COALESCE(v_error,'STAFF_CANCELLED_AFTER_REVIEW'),
         updated_at=pg_catalog.clock_timestamp()
   WHERE id=v_job.id;
  INSERT INTO public.reward_redemption_events(redemption_id,event_type,actor_user_id,event_data)
  VALUES (v_redemption.id,'manual_review',p_actor_user_id,
    pg_catalog.jsonb_build_object('action','staff_cancelled_and_refunded','job_id',v_job.id,'cancellation',v_result));
  RETURN pg_catalog.jsonb_build_object('job_id',v_job.id,'status','cancelled','cancellation',v_result);
END;
$$;

REVOKE ALL ON FUNCTION public.approve_reward_redemption_for_fulfilment(UUID,UUID) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.claim_reward_redemption_fulfilment_jobs(INTEGER) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_reward_redemption_fulfilment_job(UUID,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.resolve_reward_redemption_fulfilment_review(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.approve_reward_redemption_for_fulfilment(UUID,UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_reward_redemption_fulfilment_jobs(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_reward_redemption_fulfilment_job(UUID,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_reward_redemption_fulfilment_review(UUID,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.reward_redemption_fulfilment_jobs IS
  'Provider-neutral Rewards fulfilment outbox. Workers must use fenced leases; ambiguous outcomes go to manual review, never automatic refund.';
COMMIT;
