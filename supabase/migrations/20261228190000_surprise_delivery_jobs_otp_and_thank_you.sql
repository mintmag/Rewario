-- REWARIO
-- STAGE 9.5.209 — VERIFIED SURPRISE DELIVERY, RECIPIENT OTP AND THANK YOU
-- Adds delivery-provider/agent assignments and guest Thank You access.
-- All writes are service-role/Edge-Function only; no client can self-fulfil.

BEGIN;

CREATE TABLE public.surprise_delivery_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_reference TEXT NOT NULL UNIQUE,
  provider_type TEXT NOT NULL CHECK (provider_type IN ('rewario_fleet','courier_company')),
  legal_name TEXT NOT NULL,
  country_code CHAR(2) NOT NULL DEFAULT 'NG',
  state_code TEXT,
  city_code TEXT,
  licence_reference TEXT,
  licence_evidence_reference TEXT,
  insurance_evidence_reference TEXT,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending','approved','rejected','suspended')),
  dispatch_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (dispatch_enabled = FALSE OR approval_status = 'approved')
);

CREATE TABLE public.surprise_delivery_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id UUID NOT NULL REFERENCES public.surprise_delivery_providers(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE RESTRICT,
  agent_reference TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending','approved','rejected','suspended')),
  identity_evidence_reference TEXT,
  driving_permit_evidence_reference TEXT,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX surprise_delivery_agents_provider_idx
  ON public.surprise_delivery_agents(provider_id, approval_status);

CREATE TABLE public.surprise_delivery_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_reference TEXT NOT NULL UNIQUE,
  parcel_id UUID NOT NULL UNIQUE
    REFERENCES public.surprise_delivery_parcels(id) ON DELETE RESTRICT,
  provider_id UUID NOT NULL REFERENCES public.surprise_delivery_providers(id) ON DELETE RESTRICT,
  agent_id UUID NOT NULL REFERENCES public.surprise_delivery_agents(id) ON DELETE RESTRICT,
  job_status TEXT NOT NULL DEFAULT 'assigned'
    CHECK (job_status IN (
      'assigned','accepted','picked_up','in_transit','out_for_delivery',
      'delivered','delivery_failed','returned','cancelled'
    )),
  assigned_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  accepted_at TIMESTAMPTZ,
  custody_received_at TIMESTAMPTZ,
  out_for_delivery_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX surprise_delivery_jobs_agent_status_idx
  ON public.surprise_delivery_jobs(agent_id, job_status, assigned_at DESC);

CREATE TABLE public.surprise_delivery_job_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.surprise_delivery_jobs(id) ON DELETE RESTRICT,
  event_code TEXT NOT NULL CHECK (event_code IN (
    'assigned','accepted','custody_received','in_transit','out_for_delivery',
    'otp_issued','delivery_confirmed','delivery_failed','returned','cancelled',
    'admin_exception'
  )),
  previous_status TEXT,
  new_status TEXT,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('system','admin','delivery_agent')),
  event_location_label TEXT,
  evidence_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  event_metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_catalog.jsonb_typeof(event_metadata) = 'object'),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX surprise_delivery_job_events_job_idx
  ON public.surprise_delivery_job_events(job_id, occurred_at DESC);

CREATE TABLE public.surprise_delivery_otp_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.surprise_delivery_jobs(id) ON DELETE RESTRICT,
  recipient_phone_e164 TEXT NOT NULL,
  recipient_email TEXT,
  otp_hash TEXT NOT NULL,
  otp_ciphertext TEXT,
  encryption_key_version TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND max_attempts),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  consumed_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (id, job_id)
);
CREATE UNIQUE INDEX surprise_delivery_one_live_otp_per_job
  ON public.surprise_delivery_otp_challenges(job_id)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

CREATE TABLE public.surprise_delivery_otp_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id UUID NOT NULL REFERENCES public.surprise_delivery_otp_challenges(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('sms','whatsapp','email')),
  recipient_contact TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending','processing','sent','failed','suppressed')),
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 8),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  provider_reference TEXT,
  last_error_code TEXT,
  sent_at TIMESTAMPTZ,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (challenge_id, channel)
);
CREATE INDEX surprise_delivery_otp_notifications_due_idx
  ON public.surprise_delivery_otp_notifications(next_attempt_at, created_at)
  WHERE delivery_status IN ('pending','failed');

CREATE TABLE public.surprise_thank_you_access (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  surprise_order_id UUID NOT NULL UNIQUE
    REFERENCES public.surprise_orders(id) ON DELETE RESTRICT,
  fulfilment_id UUID NOT NULL UNIQUE
    REFERENCES public.surprise_fulfilments(id) ON DELETE RESTRICT,
  access_reference TEXT NOT NULL UNIQUE,
  access_token_hash TEXT NOT NULL UNIQUE,
  token_version INTEGER NOT NULL DEFAULT 1,
  activated_at TIMESTAMPTZ,
  first_access_at TIMESTAMPTZ,
  response_expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (response_expires_at IS NULL OR first_access_at IS NOT NULL),
  CHECK (activated_at IS NOT NULL OR first_access_at IS NULL)
);

CREATE TABLE public.surprise_thank_you_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id UUID NOT NULL UNIQUE
    REFERENCES public.surprise_thank_you_access(id) ON DELETE RESTRICT,
  message_text TEXT CHECK (message_text IS NULL OR pg_catalog.char_length(message_text) <= 500),
  voice_object_reference TEXT,
  voice_duration_seconds NUMERIC(5,2),
  video_object_reference TEXT,
  video_duration_seconds NUMERIC(5,2),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  sender_notified_at TIMESTAMPTZ,
  CHECK (message_text IS NOT NULL OR voice_object_reference IS NOT NULL OR video_object_reference IS NOT NULL),
  CHECK (voice_duration_seconds IS NULL OR (voice_duration_seconds > 0 AND voice_duration_seconds <= 30)),
  CHECK (video_duration_seconds IS NULL OR (video_duration_seconds > 0 AND video_duration_seconds <= 30)),
  CHECK ((voice_object_reference IS NULL) = (voice_duration_seconds IS NULL)),
  CHECK ((video_object_reference IS NULL) = (video_duration_seconds IS NULL))
);

-- Delivery staff permissions are distinct from administrative delivery control.
INSERT INTO public.permissions(permission_key, description)
VALUES ('perform_delivery_job','Accept and update only the delivery jobs assigned to the authenticated agent.')
ON CONFLICT (permission_key) DO NOTHING;
INSERT INTO public.app_roles(role_key, role_name, description, is_system_role)
VALUES ('delivery_agent','Rewario Delivery Agent','Performs assigned delivery jobs after manual approval.',TRUE)
ON CONFLICT (role_key) DO NOTHING;
INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('delivery_agent','perform_delivery_job')
ON CONFLICT DO NOTHING;

-- All operational and guest-secret records are private. Edge Functions use
-- the service role after independently authenticating and authorizing actors.
ALTER TABLE public.surprise_delivery_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_job_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_otp_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_thank_you_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_thank_you_responses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.surprise_delivery_providers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_delivery_agents FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_delivery_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_delivery_job_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_delivery_otp_challenges FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_delivery_otp_notifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_thank_you_access FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_thank_you_responses FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON public.surprise_delivery_providers TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.surprise_delivery_agents TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.surprise_delivery_jobs TO service_role;
GRANT SELECT, INSERT ON public.surprise_delivery_job_events TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.surprise_delivery_otp_challenges TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.surprise_delivery_otp_notifications TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.surprise_thank_you_access TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.surprise_thank_you_responses TO service_role;

CREATE OR REPLACE FUNCTION private.reject_surprise_delivery_event_mutation()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Delivery event history is immutable';
END;
$function$;
REVOKE ALL ON FUNCTION private.reject_surprise_delivery_event_mutation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER surprise_delivery_job_events_immutable
BEFORE UPDATE OR DELETE ON public.surprise_delivery_job_events
FOR EACH ROW EXECUTE FUNCTION private.reject_surprise_delivery_event_mutation();

COMMENT ON TABLE public.surprise_delivery_jobs IS
'One controlled transport assignment per physical parcel. Assignment requires an approved provider and approved agent; state changes are server-authorized and audited.';
COMMENT ON TABLE public.surprise_delivery_otp_challenges IS
'Recipient delivery OTP challenge. Store only a hash for verification; ciphertext is optional and may only be used by a trusted notification worker. Never expose OTP fields to a delivery agent.';
COMMENT ON TABLE public.surprise_thank_you_access IS
'One private guest Thank You access per physical Surprise. QR token is stored as a hash; activation follows verified delivery. Seven-day response window starts on first recipient access.';
COMMENT ON TABLE public.surprise_thank_you_responses IS
'One consolidated private response per physical Surprise, allowing text, voice and video together. Media references point to private storage objects, not public URLs.';


-- Atomic state transition: job, parcel and immutable audit event commit together.
CREATE OR REPLACE FUNCTION public.advance_surprise_delivery_job(
  p_job_id UUID,
  p_agent_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_idempotency_key TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_job public.surprise_delivery_jobs%ROWTYPE;
  v_agent public.surprise_delivery_agents%ROWTYPE;
  v_from TEXT;
  v_to TEXT;
  v_event TEXT;
  v_parcel_status TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_action NOT IN ('accept','pickup','in_transit','out_for_delivery') THEN
    RAISE EXCEPTION 'Unsupported delivery transition' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR pg_catalog.length(p_idempotency_key) < 16 THEN
    RAISE EXCEPTION 'A valid idempotency key is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agent
  FROM public.surprise_delivery_agents
  WHERE id = p_agent_id AND user_id = p_actor_user_id
    AND approval_status = 'approved'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approved delivery agent not found' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_job
  FROM public.surprise_delivery_jobs
  WHERE id = p_job_id AND agent_id = p_agent_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery job is not assigned to this agent' USING ERRCODE = '42501';
  END IF;

  CASE p_action
    WHEN 'accept' THEN v_from := 'assigned'; v_to := 'accepted'; v_event := 'accepted'; v_parcel_status := NULL;
    WHEN 'pickup' THEN v_from := 'accepted'; v_to := 'picked_up'; v_event := 'custody_received'; v_parcel_status := 'collected';
    WHEN 'in_transit' THEN v_from := 'picked_up'; v_to := 'in_transit'; v_event := 'in_transit'; v_parcel_status := 'in_transit';
    WHEN 'out_for_delivery' THEN v_from := 'in_transit'; v_to := 'out_for_delivery'; v_event := 'out_for_delivery'; v_parcel_status := 'out_for_delivery';
  END CASE;

  IF v_job.job_status <> v_from THEN
    RAISE EXCEPTION 'Delivery job state has changed' USING ERRCODE = '40001';
  END IF;

  UPDATE public.surprise_delivery_jobs
  SET job_status = v_to,
      accepted_at = CASE WHEN p_action = 'accept' THEN v_now ELSE accepted_at END,
      custody_received_at = CASE WHEN p_action = 'pickup' THEN v_now ELSE custody_received_at END,
      out_for_delivery_at = CASE WHEN p_action = 'out_for_delivery' THEN v_now ELSE out_for_delivery_at END,
      updated_at = v_now
  WHERE id = p_job_id;

  IF p_action = 'pickup' THEN
    UPDATE public.surprise_fulfilments f
    SET fulfilment_status = 'dispatched', dispatched_at = v_now, updated_at = v_now
    FROM public.surprise_delivery_parcels p
    WHERE p.id = v_job.parcel_id
      AND f.id = p.fulfilment_id
      AND f.fulfilment_status = 'ready_for_dispatch';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fulfilment is not ready to be dispatched' USING ERRCODE = '40001';
    END IF;
  END IF;

  IF v_parcel_status IS NOT NULL THEN
    UPDATE public.surprise_delivery_parcels
    SET parcel_status = v_parcel_status, updated_at = v_now,
        dispatched_at = CASE WHEN p_action = 'pickup' THEN v_now ELSE dispatched_at END
    WHERE id = v_job.parcel_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Delivery parcel no longer exists' USING ERRCODE = '23503';
    END IF;
  END IF;

  INSERT INTO public.surprise_delivery_job_events(
    job_id,event_code,previous_status,new_status,actor_user_id,actor_type,
    idempotency_key,event_metadata,occurred_at
  ) VALUES (
    p_job_id,v_event,v_from,v_to,p_actor_user_id,'delivery_agent',
    p_idempotency_key,jsonb_build_object('agent_reference',v_agent.agent_reference),v_now
  );

  RETURN v_to;
END;
$function$;
REVOKE ALL ON FUNCTION public.advance_surprise_delivery_job(UUID,UUID,UUID,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_surprise_delivery_job(UUID,UUID,UUID,TEXT,TEXT) TO service_role;



-- Recipient OTP is the only path that can complete a physical Surprise delivery.
CREATE OR REPLACE FUNCTION public.confirm_surprise_delivery_with_otp(
  p_job_id UUID,
  p_agent_id UUID,
  p_actor_user_id UUID,
  p_otp_hash TEXT,
  p_idempotency_key TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_job public.surprise_delivery_jobs%ROWTYPE;
  v_agent public.surprise_delivery_agents%ROWTYPE;
  v_challenge public.surprise_delivery_otp_challenges%ROWTYPE;
  v_fulfilment_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_otp_hash IS NULL OR pg_catalog.length(p_otp_hash) <> 64 OR p_otp_hash ~ '[^0-9a-f]' OR p_idempotency_key IS NULL OR pg_catalog.length(p_idempotency_key) < 16 THEN
    RAISE EXCEPTION 'A valid verification request is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agent
  FROM public.surprise_delivery_agents
  WHERE id = p_agent_id AND user_id = p_actor_user_id AND approval_status = 'approved'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approved delivery agent not found' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_job
  FROM public.surprise_delivery_jobs
  WHERE id = p_job_id AND agent_id = p_agent_id
  FOR UPDATE;
  IF NOT FOUND OR v_job.job_status <> 'out_for_delivery' THEN
    RAISE EXCEPTION 'Delivery job is not ready for recipient confirmation' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_challenge
  FROM public.surprise_delivery_otp_challenges
  WHERE job_id = p_job_id AND consumed_at IS NULL AND invalidated_at IS NULL
  ORDER BY issued_at DESC
  LIMIT 1
  FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  IF v_challenge.expires_at <= v_now OR v_challenge.attempt_count >= v_challenge.max_attempts THEN
    UPDATE public.surprise_delivery_otp_challenges
    SET invalidated_at = v_now
    WHERE id = v_challenge.id;
    RETURN FALSE;
  END IF;

  IF v_challenge.otp_hash <> p_otp_hash THEN
    UPDATE public.surprise_delivery_otp_challenges
    SET attempt_count = attempt_count + 1,
        invalidated_at = CASE WHEN attempt_count + 1 >= max_attempts THEN v_now ELSE invalidated_at END
    WHERE id = v_challenge.id;
    RETURN FALSE;
  END IF;

  UPDATE public.surprise_delivery_otp_challenges
  SET consumed_at = v_now
  WHERE id = v_challenge.id;

  UPDATE public.surprise_delivery_jobs
  SET job_status = 'delivered', delivered_at = v_now, closed_at = v_now, updated_at = v_now
  WHERE id = p_job_id;

  UPDATE public.surprise_delivery_parcels
  SET parcel_status = 'delivered', updated_at = v_now
  WHERE id = v_job.parcel_id
  RETURNING fulfilment_id INTO v_fulfilment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery parcel could not be confirmed' USING ERRCODE = '23503'; END IF;

  UPDATE public.surprise_fulfilments
  SET fulfilment_status = 'delivered', delivered_at = v_now, updated_at = v_now
  WHERE id = v_fulfilment_id AND fulfilment_status = 'dispatched';
  IF NOT FOUND THEN RAISE EXCEPTION 'Surprise fulfilment is not in dispatched state' USING ERRCODE = '40001'; END IF;

  UPDATE public.surprise_orders
  SET order_status = 'delivered', delivered_at = v_now, updated_at = v_now
  WHERE id = (SELECT surprise_order_id FROM public.surprise_fulfilments WHERE id = v_fulfilment_id)
    AND payment_status = 'paid';
  IF NOT FOUND THEN RAISE EXCEPTION 'Paid Surprise order could not be confirmed' USING ERRCODE = '40001'; END IF;

  -- Activate the pre-issued card access only after recipient OTP confirms handover.
  UPDATE public.surprise_thank_you_access
  SET activated_at = COALESCE(activated_at, v_now)
  WHERE fulfilment_id = v_fulfilment_id
    AND surprise_order_id = (SELECT surprise_order_id FROM public.surprise_fulfilments WHERE id = v_fulfilment_id)
    AND revoked_at IS NULL;

  INSERT INTO public.surprise_delivery_job_events(
    job_id,event_code,previous_status,new_status,actor_user_id,actor_type,
    idempotency_key,event_metadata,occurred_at
  ) VALUES (
    p_job_id,'delivery_confirmed','out_for_delivery','delivered',p_actor_user_id,
    'delivery_agent',p_idempotency_key,
    jsonb_build_object('otp_challenge_id',v_challenge.id,'verification_method','recipient_otp'),v_now
  );

  RETURN TRUE;
END;
$function$;
REVOKE ALL ON FUNCTION public.confirm_surprise_delivery_with_otp(UUID,UUID,UUID,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_surprise_delivery_with_otp(UUID,UUID,UUID,TEXT,TEXT) TO service_role;


-- Private sender-notification outbox for the single guest Thank You response.
CREATE TABLE public.surprise_thank_you_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id UUID NOT NULL UNIQUE REFERENCES public.surprise_thank_you_access(id) ON DELETE RESTRICT,
  notification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (notification_status IN ('pending','processing','sent','failed','suppressed')),
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 8),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  last_error_code TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX surprise_thank_you_notification_due_idx
  ON public.surprise_thank_you_notification_outbox(next_attempt_at,created_at)
  WHERE notification_status IN ('pending','failed');
ALTER TABLE public.surprise_thank_you_notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.surprise_thank_you_notification_outbox FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.surprise_thank_you_notification_outbox TO service_role;

CREATE OR REPLACE FUNCTION public.open_surprise_thank_you(p_access_id UUID)
RETURNS TABLE(response_expires_at TIMESTAMPTZ, has_response BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_access public.surprise_thank_you_access%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_access
  FROM public.surprise_thank_you_access
  WHERE id = p_access_id AND activated_at IS NOT NULL AND revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.surprise_thank_you_access
  SET first_access_at = COALESCE(first_access_at,v_now),
      response_expires_at = COALESCE(response_expires_at,COALESCE(first_access_at,v_now) + INTERVAL '7 days')
  WHERE id = p_access_id;

  RETURN QUERY
  SELECT a.response_expires_at,
         EXISTS(SELECT 1 FROM public.surprise_thank_you_responses r WHERE r.access_id=a.id)
  FROM public.surprise_thank_you_access a WHERE a.id=p_access_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.open_surprise_thank_you(UUID) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.open_surprise_thank_you(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_surprise_thank_you(
  p_access_id UUID,
  p_message_text TEXT,
  p_voice_object_reference TEXT,
  p_voice_duration_seconds NUMERIC,
  p_video_object_reference TEXT,
  p_video_duration_seconds NUMERIC
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_access public.surprise_thank_you_access%ROWTYPE;
  v_has_text BOOLEAN := p_message_text IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(p_message_text)) > 0;
  v_has_voice BOOLEAN := p_voice_object_reference IS NOT NULL;
  v_has_video BOOLEAN := p_video_object_reference IS NOT NULL;
BEGIN
  IF NOT (v_has_text OR v_has_voice OR v_has_video) THEN
    RAISE EXCEPTION 'A text, voice or video Thank You is required' USING ERRCODE='22023';
  END IF;
  IF p_message_text IS NOT NULL AND (pg_catalog.char_length(p_message_text) > 500 OR pg_catalog.char_length(pg_catalog.btrim(p_message_text)) = 0) THEN
    RAISE EXCEPTION 'Thank You text must contain between 1 and 500 characters' USING ERRCODE='22023';
  END IF;
  IF (v_has_voice AND (p_voice_duration_seconds IS NULL OR p_voice_duration_seconds <= 0 OR p_voice_duration_seconds > 30
        OR p_voice_object_reference NOT LIKE p_access_id::TEXT || '/voice/%'))
     OR (NOT v_has_voice AND p_voice_duration_seconds IS NOT NULL) THEN
    RAISE EXCEPTION 'Voice Thank You media reference or duration is invalid' USING ERRCODE='22023';
  END IF;
  IF (v_has_video AND (p_video_duration_seconds IS NULL OR p_video_duration_seconds <= 0 OR p_video_duration_seconds > 30
        OR p_video_object_reference NOT LIKE p_access_id::TEXT || '/video/%'))
     OR (NOT v_has_video AND p_video_duration_seconds IS NOT NULL) THEN
    RAISE EXCEPTION 'Video Thank You media reference or duration is invalid' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_access
  FROM public.surprise_thank_you_access
  WHERE id=p_access_id AND activated_at IS NOT NULL AND revoked_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR v_access.first_access_at IS NULL OR v_access.response_expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN FALSE;
  END IF;
  INSERT INTO public.surprise_thank_you_responses(
    access_id,message_text,voice_object_reference,voice_duration_seconds,
    video_object_reference,video_duration_seconds
  ) VALUES (
    p_access_id,NULLIF(pg_catalog.btrim(p_message_text),''),
    p_voice_object_reference,p_voice_duration_seconds,
    p_video_object_reference,p_video_duration_seconds
  );
  INSERT INTO public.surprise_thank_you_notification_outbox(access_id)
  VALUES (p_access_id)
  ON CONFLICT (access_id) DO NOTHING;

  -- In-app sender notification is committed with the response. The outbox
  -- remains available for separately configured email/push delivery.
  INSERT INTO public.notification_inbox(
    user_id,title,message,category,action_url,related_entity_type,related_entity_id
  )
  SELECT p.id,
         'A Thank You from your Rewario Surprise recipient',
         'The recipient has shared a private Thank You with you.',
         'surprise',
         '/customer/surprises/thank-you.html?order=' || v_access.surprise_order_id::TEXT,
         'surprise_order',
         v_access.surprise_order_id
  FROM public.surprise_orders o
  JOIN public.profiles p ON p.id=o.sender_user_id
  WHERE o.id=v_access.surprise_order_id;

  RETURN TRUE;
EXCEPTION WHEN unique_violation THEN
  RETURN FALSE;
END;
$function$;
REVOKE ALL ON FUNCTION public.submit_surprise_thank_you(UUID,TEXT,TEXT,NUMERIC,TEXT,NUMERIC) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_surprise_thank_you(UUID,TEXT,TEXT,NUMERIC,TEXT,NUMERIC) TO service_role;


COMMIT;
