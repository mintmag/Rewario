-- Stage 9.5.268 — Resend inbound email threads and message metadata.
BEGIN;

ALTER TABLE public.communication_conversations
  ADD COLUMN IF NOT EXISTS email_thread_key text NOT NULL DEFAULT 'default';

ALTER TABLE public.communication_conversations
  DROP CONSTRAINT IF EXISTS communication_conversations_channel_provider_account_id_external_contact_id_key;
ALTER TABLE public.communication_conversations
  ADD CONSTRAINT communication_conversations_provider_thread_unique
  UNIQUE(channel,provider_account_id,external_contact_id,email_thread_key);

ALTER TABLE public.communication_messages
  ADD COLUMN IF NOT EXISTS email_message_id text,
  ADD COLUMN IF NOT EXISTS email_in_reply_to text,
  ADD COLUMN IF NOT EXISTS email_references text[] NOT NULL DEFAULT ARRAY[]::text[];

CREATE INDEX IF NOT EXISTS idx_communication_messages_email_message_id
  ON public.communication_messages(email_message_id) WHERE email_message_id IS NOT NULL;

COMMENT ON COLUMN public.communication_conversations.email_thread_key IS
'Canonical email thread root identifier; WhatsApp conversations use the default key.';
COMMENT ON COLUMN public.communication_messages.email_message_id IS
'RFC Message-ID header from Resend inbound email; not used as account identity evidence.';
COMMENT ON COLUMN public.communication_messages.email_references IS
'Bounded RFC References header identifiers used only for email thread grouping.';

COMMIT;
