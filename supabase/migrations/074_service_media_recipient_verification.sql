-- Rewario Stage 9.5.154
-- Recipient verification challenges for service-media playback.
-- OTPs and recipient destinations are never exposed to browser database access.
CREATE TABLE IF NOT EXISTS public.service_media_verification_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  context_type text NOT NULL CHECK (context_type IN ('physical_surprise','corporate_gift')),
  context_id uuid NOT NULL,
  recipient_contact_hash text NOT NULL CHECK (recipient_contact_hash ~ '^[a-f0-9]{64}$'),
  otp_hash text NOT NULL CHECK (otp_hash ~ '^[a-f0-9]{64}$'),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  delivery_status text NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending','sent','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_service_media_challenges_context
  ON public.service_media_verification_challenges(context_type, context_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_media_challenges_expiry
  ON public.service_media_verification_challenges(expires_at)
  WHERE consumed_at IS NULL;
ALTER TABLE public.service_media_verification_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_media_verification_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.service_media_verification_challenges TO service_role;

CREATE OR REPLACE FUNCTION public.consume_service_media_verification_challenge(
  p_challenge_id uuid,
  p_otp_hash text
)
RETURNS TABLE(context_type text, context_id uuid, verified boolean, recipient_contact_hash text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_row public.service_media_verification_challenges%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM public.service_media_verification_challenges
  WHERE id = p_challenge_id
  FOR UPDATE;

  IF NOT FOUND OR v_row.consumed_at IS NOT NULL
     OR v_row.delivery_status <> 'sent'
     OR v_row.expires_at <= now()
     OR v_row.attempt_count >= v_row.max_attempts THEN
    RETURN QUERY SELECT NULL::text, NULL::uuid, false, NULL::text;
    RETURN;
  END IF;

  IF v_row.otp_hash <> lower(p_otp_hash) THEN
    UPDATE public.service_media_verification_challenges
    SET attempt_count = attempt_count + 1
    WHERE id = p_challenge_id;
    RETURN QUERY SELECT NULL::text, NULL::uuid, false, NULL::text;
    RETURN;
  END IF;

  UPDATE public.service_media_verification_challenges
  SET consumed_at = now(), attempt_count = attempt_count + 1
  WHERE id = p_challenge_id;

  RETURN QUERY SELECT v_row.context_type, v_row.context_id, true, v_row.recipient_contact_hash;
END;
$$;
REVOKE ALL ON FUNCTION public.consume_service_media_verification_challenge(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_service_media_verification_challenge(uuid,text) TO service_role;

COMMENT ON TABLE public.service_media_verification_challenges IS
'Short-lived recipient OTP challenges used before issuing private service-media playback grants. OTP and contact values are stored only as keyed hashes.';
