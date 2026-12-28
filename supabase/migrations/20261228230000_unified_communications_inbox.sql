-- Stage 9.5.263 — Rewario unified communications inbox foundation.
-- Provider webhooks are the only writers. Browser roles receive no table access.

BEGIN;

CREATE TABLE IF NOT EXISTS public.communication_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email','whatsapp')),
  provider_code text NOT NULL CHECK (provider_code IN ('resend','meta_whatsapp')),
  provider_account_id text NOT NULL,
  external_contact_id text NOT NULL,
  contact_display_name text,
  contact_email text,
  contact_phone text,
  linked_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  support_ticket_id uuid REFERENCES public.support_tickets(id) ON DELETE SET NULL,
  conversation_status text NOT NULL DEFAULT 'open'
    CHECK (conversation_status IN ('open','pending','resolved','archived')),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel, provider_account_id, external_contact_id)
);

CREATE INDEX IF NOT EXISTS idx_communication_conversations_inbox
  ON public.communication_conversations(channel, conversation_status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_communication_conversations_linked_user
  ON public.communication_conversations(linked_user_id) WHERE linked_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_communication_conversations_support_ticket
  ON public.communication_conversations(support_ticket_id) WHERE support_ticket_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.communication_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  channel text NOT NULL CHECK (channel IN ('email','whatsapp')),
  provider_code text NOT NULL CHECK (provider_code IN ('resend','meta_whatsapp')),
  provider_message_id text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  message_type text NOT NULL DEFAULT 'text'
    CHECK (message_type IN ('text','image','audio','video','document','template','unknown')),
  subject text,
  message_text text,
  media_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_timestamp timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider_code, provider_message_id),
  CONSTRAINT communication_message_text_size CHECK (message_text IS NULL OR pg_catalog.length(message_text) <= 10000),
  CONSTRAINT communication_media_metadata_object CHECK (pg_catalog.jsonb_typeof(media_metadata) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_communication_messages_conversation
  ON public.communication_messages(conversation_id, provider_timestamp, created_at);

CREATE TABLE IF NOT EXISTS public.communication_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code text NOT NULL CHECK (provider_code IN ('resend','meta_whatsapp')),
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  processing_status text NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received','processed','ignored','failed')),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE(provider_code, provider_event_id)
);

ALTER TABLE public.communication_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_provider_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.communication_conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.communication_messages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.communication_provider_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_conversations TO service_role;
GRANT ALL ON public.communication_messages TO service_role;
GRANT ALL ON public.communication_provider_events TO service_role;

COMMENT ON TABLE public.communication_conversations IS
'Unified email and WhatsApp conversation index. Service-role Edge Functions only; staff access must be mediated by permission- and scope-checked APIs.';
COMMENT ON TABLE public.communication_messages IS
'Provider message ledger for unified communications. Message content is not directly exposed to browser roles.';
COMMENT ON TABLE public.communication_provider_events IS
'Idempotency ledger for signed inbound communication provider events.';

COMMIT;
