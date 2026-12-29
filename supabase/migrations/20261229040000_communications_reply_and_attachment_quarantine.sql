-- Stage 9.5.269 — authenticated email replies and quarantined inbound attachments.
BEGIN;

ALTER TABLE public.communication_messages
  ADD COLUMN IF NOT EXISTS email_authentication_status text NOT NULL DEFAULT 'unknown'
    CHECK (email_authentication_status IN ('unknown','authenticated','failed'));

CREATE TABLE IF NOT EXISTS public.communication_message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.communication_messages(id) ON DELETE CASCADE,
  provider_attachment_id text NOT NULL,
  filename text,
  content_type text,
  byte_size bigint,
  content_disposition text,
  content_id text,
  attachment_status text NOT NULL DEFAULT 'metadata_only'
    CHECK (attachment_status IN ('metadata_only','quarantined','rejected')),
  scan_status text NOT NULL DEFAULT 'not_scanned'
    CHECK (scan_status IN ('not_scanned','pending','clean','malicious','error')),
  quarantine_path text,
  sha256_hex text,
  created_at timestamptz NOT NULL DEFAULT now(),
  quarantined_at timestamptz,
  UNIQUE(message_id,provider_attachment_id),
  CHECK (byte_size IS NULL OR byte_size >= 0)
);
ALTER TABLE public.communication_message_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_message_attachments FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_message_attachments TO service_role;

CREATE TABLE IF NOT EXISTS public.communication_outbound_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL,
  approved_by uuid NOT NULL,
  recipient_email text NOT NULL,
  from_email text NOT NULL,
  subject text NOT NULL,
  message_text text NOT NULL,
  in_reply_to text NOT NULL,
  references_header text[] NOT NULL DEFAULT ARRAY[]::text[],
  idempotency_key text NOT NULL UNIQUE,
  payload_fingerprint text NOT NULL,
  reply_status text NOT NULL DEFAULT 'approved'
    CHECK (reply_status IN ('approved','sending','sent','failed')),
  provider_message_id text,
  email_message_id text,
  provider_error_code text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(message_text) BETWEEN 1 AND 5000),
  CHECK (length(subject) BETWEEN 1 AND 500),
  CHECK (length(in_reply_to) BETWEEN 3 AND 500)
);
CREATE INDEX IF NOT EXISTS idx_communication_outbound_replies_conversation
  ON public.communication_outbound_replies(conversation_id,created_at DESC);
ALTER TABLE public.communication_outbound_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_outbound_replies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_outbound_replies TO service_role;

CREATE TABLE IF NOT EXISTS public.communication_outbound_reply_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reply_id uuid NOT NULL REFERENCES public.communication_outbound_replies(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('approved','send_started','send_succeeded','send_failed')),
  request_id text,
  event_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.communication_outbound_reply_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_outbound_reply_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_outbound_reply_events TO service_role;

CREATE OR REPLACE FUNCTION public.reject_communication_outbound_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  RAISE EXCEPTION 'Communication outbound audit events are append-only';
END;
$$;
REVOKE ALL ON FUNCTION public.reject_communication_outbound_event_mutation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS communication_outbound_reply_events_append_only ON public.communication_outbound_reply_events;
CREATE TRIGGER communication_outbound_reply_events_append_only
BEFORE UPDATE OR DELETE ON public.communication_outbound_reply_events
FOR EACH ROW EXECUTE FUNCTION public.reject_communication_outbound_event_mutation();

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES (
  'communication-quarantine',
  'communication-quarantine',
  false,
  8388608,
  ARRAY['application/pdf','image/jpeg','image/png','text/plain']::text[]
)
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE public.communication_message_attachments IS
'Private inbound email attachment metadata and quarantine registry. Files remain unavailable until a malware scanner explicitly clears them.';
COMMENT ON TABLE public.communication_outbound_replies IS
'Staff-approved email replies. A user action is required for every send; provider idempotency prevents duplicate sends.';
COMMENT ON TABLE public.communication_outbound_reply_events IS
'Append-only audit trail for human approval and provider send outcomes.';
COMMIT;
