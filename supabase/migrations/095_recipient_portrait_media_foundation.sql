-- ============================================================
-- REWARIO — MIGRATION 095
-- PRIVATE RECIPIENT PORTRAIT MEDIA FOUNDATION
--
-- This file is part of the code-first architecture sequence.
-- Do not apply it until the complete code review and migration
-- window. No storage bucket is created by this migration.
-- ============================================================

ALTER TABLE public.media_assets
  DROP CONSTRAINT IF EXISTS media_assets_media_type_check,
  DROP CONSTRAINT IF EXISTS media_assets_purpose_check;

ALTER TABLE public.media_assets
  ADD CONSTRAINT media_assets_media_type_check
    CHECK (media_type IN ('image', 'audio', 'video')),
  ADD CONSTRAINT media_assets_purpose_check
    CHECK (purpose IN (
      'sender_voice_greeting',
      'sender_video_greeting',
      'gift_message_audio',
      'gift_message_video',
      'corporate_greeting',
      'circle_greeting',
      'recipient_portrait'
    ));

ALTER TABLE public.media_attachments
  DROP CONSTRAINT IF EXISTS media_attachments_attachment_role_check;

ALTER TABLE public.media_attachments
  ADD CONSTRAINT media_attachments_attachment_role_check
    CHECK (attachment_role IN (
      'sender_voice_greeting',
      'sender_video_greeting',
      'card_audio',
      'card_video',
      'corporate_audio_greeting',
      'corporate_video_greeting',
      'circle_audio_greeting',
      'circle_video_greeting',
      'recipient_portrait'
    ));

ALTER TABLE public.media_processing_jobs
  DROP CONSTRAINT IF EXISTS media_processing_jobs_job_type_check;

ALTER TABLE public.media_processing_jobs
  ADD CONSTRAINT media_processing_jobs_job_type_check
    CHECK (job_type IN (
      'validate',
      'compress_audio',
      'compress_video',
      'transcode_audio',
      'transcode_video',
      'generate_thumbnail',
      'generate_waveform',
      'moderation_scan',
      'sanitize_image',
      'generate_portrait_derivative'
    ));

CREATE INDEX IF NOT EXISTS idx_media_assets_recipient_portrait
  ON public.media_assets(owner_user_id, created_at DESC)
  WHERE purpose = 'recipient_portrait' AND privacy_status <> 'deleted';

COMMENT ON COLUMN public.media_assets.metadata IS
  'Allowlisted non-sensitive media metadata. For recipient portraits, store consent version, presentation style, source context and processing state only; never store raw image bytes or public URLs.';

COMMENT ON TABLE public.media_assets IS
  'Private media metadata. Recipient portrait images remain unavailable until validated, sanitized, approved and accessed through an authorised short-lived URL.';

-- No grants are added. Existing backend-only access boundaries remain.
-- Existing storage policies remain private; bucket provisioning and
-- deployment are deliberately deferred until the upload pipeline is ready.


-- Atomic, service-role-only claim for the portrait sanitisation worker.
-- SECURITY INVOKER preserves the caller's table privileges and RLS context.
CREATE OR REPLACE FUNCTION public.claim_recipient_portrait_processing_job(p_job_id UUID)
RETURNS SETOF public.media_processing_jobs
LANGUAGE SQL
SECURITY INVOKER
SET search_path = ''
AS $function$
  UPDATE public.media_processing_jobs
     SET status = 'processing',
         attempts = attempts + 1,
         started_at = pg_catalog.now(),
         error_message = NULL
   WHERE id = p_job_id
     AND job_type = 'sanitize_image'
     AND status = 'queued'
     AND attempts < max_attempts
  RETURNING *;
$function$;

REVOKE ALL ON FUNCTION public.claim_recipient_portrait_processing_job(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_recipient_portrait_processing_job(UUID)
  TO service_role;

COMMENT ON FUNCTION public.claim_recipient_portrait_processing_job(UUID) IS
  'Atomically claims one queued recipient-portrait sanitisation job. Service-role worker only.';
