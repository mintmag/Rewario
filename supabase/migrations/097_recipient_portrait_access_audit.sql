-- REWARIO — MIGRATION 097
-- Audited access for approved recipient portraits used by trusted
-- digital-card rendering and physical print-proof workers.
-- Code-first only: do not apply to hosted Supabase before full review.

CREATE TABLE IF NOT EXISTS public.recipient_portrait_access_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID, -- Nullable and intentionally not FK-bound so denied unknown IDs can also be audited.
  context_type TEXT NOT NULL CHECK (context_type IN ('digital_gift','physical_surprise')),
  context_id UUID NOT NULL,
  access_purpose TEXT NOT NULL CHECK (access_purpose IN (
    'digital_card_preview','digital_card_render',
    'physical_card_preview','physical_print_proof'
  )),
  result TEXT NOT NULL CHECK (result IN ('issued','blocked','failed')),
  reason_code TEXT NOT NULL CHECK (reason_code ~ '^[a-z0-9_]{2,80}$'),
  worker_identity TEXT NOT NULL CHECK (length(trim(worker_identity)) BETWEEN 3 AND 100),
  request_id TEXT CHECK (request_id IS NULL OR length(request_id) <= 128),
  signed_url_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT recipient_portrait_access_event_expiry_check
    CHECK (result = 'issued' OR signed_url_expires_at IS NULL)
);

CREATE INDEX IF NOT EXISTS recipient_portrait_access_media_idx
  ON public.recipient_portrait_access_events(media_id, created_at DESC);
CREATE INDEX IF NOT EXISTS recipient_portrait_access_context_idx
  ON public.recipient_portrait_access_events(context_type, context_id, created_at DESC);
CREATE INDEX IF NOT EXISTS recipient_portrait_access_result_idx
  ON public.recipient_portrait_access_events(result, created_at DESC);

ALTER TABLE public.recipient_portrait_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recipient_portrait_access_events
  FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON TABLE public.recipient_portrait_access_events TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_recipient_portrait_access_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Recipient portrait access events are append-only.';
END;
$function$;

REVOKE ALL ON FUNCTION private.prevent_recipient_portrait_access_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS recipient_portrait_access_events_immutable
  ON public.recipient_portrait_access_events;
CREATE TRIGGER recipient_portrait_access_events_immutable
  BEFORE UPDATE OR DELETE ON public.recipient_portrait_access_events
  FOR EACH ROW EXECUTE FUNCTION private.prevent_recipient_portrait_access_event_mutation();

COMMENT ON TABLE public.recipient_portrait_access_events IS
  'Append-only audit of trusted renderer and print-proof access decisions. Signed URLs and storage paths are never stored.';

