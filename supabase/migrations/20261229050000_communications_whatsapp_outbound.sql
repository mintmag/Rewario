-- Stage 9.5.270 — staff-approved WhatsApp support replies and delivery reconciliation.
BEGIN;

CREATE TABLE IF NOT EXISTS public.communication_outbound_whatsapp_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL,
  approved_by uuid NOT NULL,
  recipient_wa_id text NOT NULL,
  template_key text NOT NULL,
  template_name text NOT NULL,
  language_code text NOT NULL,
  body_parameters jsonb NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key text NOT NULL UNIQUE,
  payload_fingerprint text NOT NULL,
  reply_status text NOT NULL DEFAULT 'approved'
    CHECK (reply_status IN ('approved','sending','accepted','sent','delivered','read','failed','unknown')),
  provider_message_id text UNIQUE,
  provider_error_code text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  last_status_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (recipient_wa_id ~ '^[0-9]{7,20}$'),
  CHECK (template_key ~ '^[a-z0-9_]{2,64}$'),
  CHECK (template_name ~ '^[a-z0-9_]{2,128}$'),
  CHECK (language_code ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  CHECK (jsonb_typeof(body_parameters) = 'array' AND jsonb_array_length(body_parameters) <= 20)
);
CREATE INDEX IF NOT EXISTS idx_communication_outbound_whatsapp_conversation
  ON public.communication_outbound_whatsapp_replies(conversation_id, created_at DESC);
ALTER TABLE public.communication_outbound_whatsapp_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_outbound_whatsapp_replies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_outbound_whatsapp_replies TO service_role;

CREATE TABLE IF NOT EXISTS public.communication_outbound_whatsapp_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reply_id uuid NOT NULL REFERENCES public.communication_outbound_whatsapp_replies(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  provider_event_id text UNIQUE,
  event_type text NOT NULL CHECK (event_type IN (
    'approved','send_started','send_accepted','send_failed','send_uncertain',
    'sent','delivered','read','failed'
  )),
  request_id text,
  event_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.communication_outbound_whatsapp_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_outbound_whatsapp_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_outbound_whatsapp_events TO service_role;

CREATE OR REPLACE FUNCTION public.reject_communication_outbound_whatsapp_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  RAISE EXCEPTION 'WhatsApp communication audit events are append-only';
END;
$$;
REVOKE ALL ON FUNCTION public.reject_communication_outbound_whatsapp_event_mutation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS communication_outbound_whatsapp_events_append_only ON public.communication_outbound_whatsapp_events;
CREATE TRIGGER communication_outbound_whatsapp_events_append_only
BEFORE UPDATE OR DELETE ON public.communication_outbound_whatsapp_events
FOR EACH ROW EXECUTE FUNCTION public.reject_communication_outbound_whatsapp_event_mutation();

COMMENT ON TABLE public.communication_outbound_whatsapp_replies IS
'Staff-approved Meta WhatsApp support template sends. Sends are restricted to an active customer-initiated service window and are never automatic.';
COMMENT ON TABLE public.communication_outbound_whatsapp_events IS
'Append-only staff approval, provider acceptance and WhatsApp delivery-status audit events.';
COMMIT;
