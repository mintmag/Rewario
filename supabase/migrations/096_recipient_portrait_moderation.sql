-- REWARIO — MIGRATION 096
-- Recipient portrait moderation, independent approval and immutable decisions.
-- Code-first only: do not apply to hosted Supabase until the full migration review.

INSERT INTO public.permissions(permission_key, description)
VALUES
 ('review_recipient_portraits', 'Review and decide recipient portrait moderation cases.')
ON CONFLICT (permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.recipient_portrait_moderation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID NOT NULL REFERENCES public.media_assets(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_role_snapshot TEXT NOT NULL CHECK (length(trim(actor_role_snapshot)) BETWEEN 1 AND 300),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  reason_code TEXT NOT NULL CHECK (reason_code IN (
    'appropriate','consent_unclear','identity_or_privacy_concern',
    'inappropriate_content','image_quality','other'
  )),
  reviewer_note TEXT NOT NULL CHECK (length(trim(reviewer_note)) BETWEEN 10 AND 1000),
  previous_moderation_status TEXT NOT NULL,
  resulting_moderation_status TEXT NOT NULL,
  request_id TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS recipient_portrait_moderation_media_idx
  ON public.recipient_portrait_moderation_events(media_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS recipient_portrait_moderation_actor_idx
  ON public.recipient_portrait_moderation_events(actor_user_id, decided_at DESC);

ALTER TABLE public.recipient_portrait_moderation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recipient_portrait_moderation_events
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.recipient_portrait_moderation_events TO service_role;

CREATE OR REPLACE FUNCTION public.decide_recipient_portrait_moderation(
  p_media_id UUID,
  p_actor_user_id UUID,
  p_actor_role_snapshot TEXT,
  p_decision TEXT,
  p_reason_code TEXT,
  p_reviewer_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(media_id UUID, moderation_status TEXT, decided_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_media public.media_assets%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_media_id IS NULL OR p_actor_user_id IS NULL
     OR p_actor_role_snapshot IS NULL OR length(trim(p_actor_role_snapshot)) NOT BETWEEN 1 AND 300
     OR p_decision NOT IN ('approved','rejected')
     OR p_reason_code NOT IN ('appropriate','consent_unclear',
       'identity_or_privacy_concern','inappropriate_content','image_quality','other')
     OR p_reviewer_note IS NULL
     OR length(trim(p_reviewer_note)) NOT BETWEEN 10 AND 1000
     OR (p_request_id IS NOT NULL AND length(p_request_id) > 128)
  THEN
    RAISE EXCEPTION 'Invalid portrait moderation decision.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_media
  FROM public.media_assets
  WHERE id = p_media_id AND purpose = 'recipient_portrait'
  FOR UPDATE;

  IF NOT FOUND OR v_media.processing_status <> 'ready'
     OR v_media.moderation_status <> 'pending'
     OR v_media.privacy_status <> 'private'
     OR v_media.owner_user_id = p_actor_user_id
     OR v_media.third_party_consent_confirmed IS DISTINCT FROM TRUE
  THEN
    RAISE EXCEPTION 'Portrait is not eligible for independent moderation.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.media_assets
  SET moderation_status = p_decision,
      privacy_status = CASE WHEN p_decision = 'rejected' THEN 'restricted' ELSE 'private' END,
      updated_at = v_now
  WHERE id = p_media_id;

  IF p_decision = 'rejected' THEN
    UPDATE public.media_attachments
    SET is_active = FALSE
    WHERE media_id = p_media_id AND attachment_role = 'recipient_portrait' AND is_active = TRUE;
  END IF;

  INSERT INTO public.recipient_portrait_moderation_events(
    media_id, actor_user_id, actor_role_snapshot, decision, reason_code, reviewer_note,
    previous_moderation_status, resulting_moderation_status, request_id, decided_at
  ) VALUES (
    p_media_id, p_actor_user_id, trim(p_actor_role_snapshot), p_decision, p_reason_code, trim(p_reviewer_note),
    v_media.moderation_status, p_decision, p_request_id, v_now
  );

  RETURN QUERY SELECT p_media_id, p_decision, v_now;
END;
$function$;

REVOKE ALL ON FUNCTION public.decide_recipient_portrait_moderation(UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decide_recipient_portrait_moderation(UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_recipient_portrait_moderation_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Recipient portrait moderation events are append-only.';
END;
$function$;

DROP TRIGGER IF EXISTS recipient_portrait_moderation_events_immutable
  ON public.recipient_portrait_moderation_events;
CREATE TRIGGER recipient_portrait_moderation_events_immutable
  BEFORE UPDATE OR DELETE ON public.recipient_portrait_moderation_events
  FOR EACH ROW EXECUTE FUNCTION private.prevent_recipient_portrait_moderation_event_mutation();

COMMENT ON TABLE public.recipient_portrait_moderation_events IS
  'Append-only record of independent recipient portrait moderation decisions. Portraits remain private after approval until a separate access grant is issued.';
