-- Stage 9.5.271 — WhatsApp support opt-out and suppression ledger.
BEGIN;

CREATE TABLE IF NOT EXISTS public.communication_whatsapp_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL DEFAULT 'whatsapp' CHECK (channel = 'whatsapp'),
  provider_code text NOT NULL DEFAULT 'meta_whatsapp' CHECK (provider_code = 'meta_whatsapp'),
  provider_account_id text NOT NULL,
  external_contact_id text NOT NULL CHECK (external_contact_id ~ '^[0-9]{7,20}$'),
  purpose text NOT NULL DEFAULT 'support' CHECK (purpose = 'support'),
  preference_status text NOT NULL CHECK (preference_status IN ('opted_in','opted_out')),
  preference_source text NOT NULL CHECK (preference_source IN ('customer_message')),
  last_provider_message_id text NOT NULL,
  effective_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(channel, provider_account_id, external_contact_id, purpose)
);
CREATE INDEX IF NOT EXISTS idx_communication_whatsapp_preferences_status
  ON public.communication_whatsapp_preferences(provider_account_id, preference_status, updated_at DESC);
ALTER TABLE public.communication_whatsapp_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_whatsapp_preferences FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.communication_whatsapp_preferences TO service_role;

CREATE TABLE IF NOT EXISTS public.communication_whatsapp_preference_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  preference_id uuid NOT NULL REFERENCES public.communication_whatsapp_preferences(id) ON DELETE RESTRICT,
  provider_event_id text NOT NULL UNIQUE,
  provider_message_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('opted_in','opted_out')),
  event_source text NOT NULL DEFAULT 'customer_message' CHECK (event_source = 'customer_message'),
  event_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.communication_whatsapp_preference_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_whatsapp_preference_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.communication_whatsapp_preference_events FROM service_role;
GRANT SELECT, INSERT ON public.communication_whatsapp_preference_events TO service_role;

CREATE OR REPLACE FUNCTION public.reject_communication_whatsapp_preference_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  RAISE EXCEPTION 'WhatsApp preference audit events are append-only';
END;
$$;
REVOKE ALL ON FUNCTION public.reject_communication_whatsapp_preference_event_mutation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS communication_whatsapp_preference_events_append_only ON public.communication_whatsapp_preference_events;
CREATE TRIGGER communication_whatsapp_preference_events_append_only
BEFORE UPDATE OR DELETE ON public.communication_whatsapp_preference_events
FOR EACH ROW EXECUTE FUNCTION public.reject_communication_whatsapp_preference_event_mutation();

CREATE OR REPLACE FUNCTION public.record_communication_whatsapp_support_preference(
  p_provider_account_id text,
  p_external_contact_id text,
  p_provider_message_id text,
  p_event_type text,
  p_event_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SET search_path=pg_catalog,public
AS $$
DECLARE
  v_preference_id uuid;
  v_event_id text;
BEGIN
  IF p_provider_account_id IS NULL OR p_provider_account_id !~ '^[0-9]{5,30}$'
     OR p_external_contact_id IS NULL OR p_external_contact_id !~ '^[0-9]{7,20}$'
     OR p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 8 AND 255
     OR p_event_type IS NULL OR p_event_type NOT IN ('opted_in','opted_out')
     OR p_event_at IS NULL THEN
    RAISE EXCEPTION 'Invalid WhatsApp preference event';
  END IF;

  INSERT INTO public.communication_whatsapp_preferences (
    provider_account_id, external_contact_id, preference_status, preference_source,
    last_provider_message_id, effective_at, updated_at
  ) VALUES (
    p_provider_account_id, p_external_contact_id, p_event_type, 'customer_message',
    p_provider_message_id, p_event_at, now()
  )
  ON CONFLICT (channel, provider_account_id, external_contact_id, purpose)
  DO UPDATE SET
    preference_status = EXCLUDED.preference_status,
    preference_source = EXCLUDED.preference_source,
    last_provider_message_id = EXCLUDED.last_provider_message_id,
    effective_at = EXCLUDED.effective_at,
    updated_at = now()
  WHERE EXCLUDED.effective_at >= public.communication_whatsapp_preferences.effective_at
  RETURNING id INTO v_preference_id;

  IF v_preference_id IS NULL THEN
    SELECT id INTO v_preference_id
    FROM public.communication_whatsapp_preferences
    WHERE channel = 'whatsapp'
      AND provider_account_id = p_provider_account_id
      AND external_contact_id = p_external_contact_id
      AND purpose = 'support';
  END IF;

  v_event_id := 'meta_whatsapp:' || p_provider_message_id || ':' || p_event_type;
  INSERT INTO public.communication_whatsapp_preference_events (
    preference_id, provider_event_id, provider_message_id, event_type, event_at
  ) VALUES (v_preference_id, v_event_id, p_provider_message_id, p_event_type, p_event_at)
  ON CONFLICT (provider_event_id) DO NOTHING;

  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_communication_whatsapp_support_preference(text,text,text,text,timestamptz) TO service_role;

COMMENT ON TABLE public.communication_whatsapp_preferences IS
'Current customer WhatsApp support-channel preference. A customer STOP/UNSUBSCRIBE command suppresses outbound support replies until a later explicit START/UNSTOP command.';
COMMENT ON TABLE public.communication_whatsapp_preference_events IS
'Append-only audit of customer-authored WhatsApp support opt-in and opt-out commands.';
COMMIT;
