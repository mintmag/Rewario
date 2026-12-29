-- Stage 9.5.272 — channel- and purpose-scoped communication consent governance.
BEGIN;
CREATE TABLE IF NOT EXISTS public.communication_channel_preferences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 channel text NOT NULL CHECK(channel IN ('email','sms','whatsapp')),
 provider_code text NOT NULL CHECK(provider_code IN ('resend','termii','twilio','messagebird','vonage','meta_whatsapp')),
 provider_account_id text NOT NULL,
 external_contact_id text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('support','marketing')),
 preference_status text NOT NULL CHECK(preference_status IN ('opted_in','opted_out')),
 preference_source text NOT NULL CHECK(preference_source IN ('customer_message','customer_portal','provider_webhook','admin_recorded')),
 evidence_reference text,
 actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 effective_at timestamptz NOT NULL,
 last_event_key text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(channel,provider_code,provider_account_id,external_contact_id,purpose),
 CHECK(length(trim(provider_account_id)) BETWEEN 1 AND 255),
 CHECK(length(trim(external_contact_id)) BETWEEN 1 AND 320)
);
CREATE INDEX IF NOT EXISTS idx_communication_channel_preferences_status ON public.communication_channel_preferences(channel,purpose,preference_status,updated_at DESC);
ALTER TABLE public.communication_channel_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_channel_preferences FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.communication_channel_preferences TO service_role;
CREATE TABLE IF NOT EXISTS public.communication_channel_preference_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 preference_id uuid NOT NULL REFERENCES public.communication_channel_preferences(id) ON DELETE RESTRICT,
 event_key text NOT NULL UNIQUE,
 channel text NOT NULL CHECK(channel IN ('email','sms','whatsapp')),
 provider_code text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN ('support','marketing')),
 event_type text NOT NULL CHECK(event_type IN ('opted_in','opted_out')),
 event_source text NOT NULL CHECK(event_source IN ('customer_message','customer_portal','provider_webhook','admin_recorded')),
 evidence_reference text,
 actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 event_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.communication_channel_preference_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_channel_preference_events FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.communication_channel_preference_events FROM service_role;
GRANT SELECT,INSERT ON public.communication_channel_preference_events TO service_role;
CREATE OR REPLACE FUNCTION public.reject_communication_channel_preference_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'Communication preference audit events are append-only'; END;
$$;
REVOKE ALL ON FUNCTION public.reject_communication_channel_preference_event_mutation() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS communication_channel_preference_events_append_only ON public.communication_channel_preference_events;
CREATE TRIGGER communication_channel_preference_events_append_only BEFORE UPDATE OR DELETE ON public.communication_channel_preference_events FOR EACH ROW EXECUTE FUNCTION public.reject_communication_channel_preference_event_mutation();
CREATE OR REPLACE FUNCTION public.record_communication_channel_preference(
 p_channel text,p_provider_code text,p_provider_account_id text,p_external_contact_id text,
 p_purpose text,p_event_type text,p_event_source text,p_event_key text,p_event_at timestamptz,
 p_evidence_reference text DEFAULT NULL,p_actor_user_id uuid DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE v_id uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_event_key,0));
 IF EXISTS(SELECT 1 FROM public.communication_channel_preference_events WHERE event_key=p_event_key) THEN RETURN false; END IF;
 IF p_channel IS NULL OR p_provider_code IS NULL OR p_purpose IS NULL OR p_event_type IS NULL OR p_event_source IS NULL OR p_event_key IS NULL OR p_event_at IS NULL
 OR p_channel NOT IN ('email','sms','whatsapp')
 OR (p_channel='email' AND p_provider_code<>'resend')
 OR (p_channel='whatsapp' AND p_provider_code<>'meta_whatsapp')
 OR (p_channel='sms' AND p_provider_code NOT IN ('termii','twilio','messagebird','vonage'))
 OR p_provider_account_id IS NULL OR length(trim(p_provider_account_id)) NOT BETWEEN 1 AND 255
 OR p_external_contact_id IS NULL OR length(trim(p_external_contact_id)) NOT BETWEEN 1 AND 320
 OR p_purpose NOT IN ('support','marketing') OR p_event_type NOT IN ('opted_in','opted_out')
 OR p_event_source NOT IN ('customer_message','customer_portal','provider_webhook','admin_recorded')
 OR p_event_key IS NULL OR length(p_event_key) NOT BETWEEN 8 AND 512 OR p_event_at IS NULL
 OR (p_event_source='customer_message' AND (p_channel<>'whatsapp' OR p_purpose<>'support'))
 OR (p_event_source IN ('customer_portal','provider_webhook') AND p_actor_user_id IS NOT NULL) THEN RAISE EXCEPTION 'Invalid communication preference event'; END IF;
 INSERT INTO public.communication_channel_preferences(channel,provider_code,provider_account_id,external_contact_id,purpose,preference_status,preference_source,evidence_reference,actor_user_id,effective_at,last_event_key,updated_at)
 VALUES(p_channel,p_provider_code,trim(p_provider_account_id),lower(trim(p_external_contact_id)),p_purpose,p_event_type,p_event_source,left(p_evidence_reference,512),p_actor_user_id,p_event_at,p_event_key,now())
 ON CONFLICT(channel,provider_code,provider_account_id,external_contact_id,purpose)
 DO UPDATE SET preference_status=EXCLUDED.preference_status,preference_source=EXCLUDED.preference_source,evidence_reference=EXCLUDED.evidence_reference,actor_user_id=EXCLUDED.actor_user_id,effective_at=EXCLUDED.effective_at,last_event_key=EXCLUDED.last_event_key,updated_at=now()
 WHERE EXCLUDED.effective_at>=public.communication_channel_preferences.effective_at
 RETURNING id INTO v_id;
 IF v_id IS NULL THEN SELECT id INTO v_id FROM public.communication_channel_preferences WHERE channel=p_channel AND provider_code=p_provider_code AND provider_account_id=trim(p_provider_account_id) AND external_contact_id=lower(trim(p_external_contact_id)) AND purpose=p_purpose; END IF;
 INSERT INTO public.communication_channel_preference_events(preference_id,event_key,channel,provider_code,purpose,event_type,event_source,evidence_reference,actor_user_id,event_at)
 VALUES(v_id,p_event_key,p_channel,p_provider_code,p_purpose,p_event_type,p_event_source,left(p_evidence_reference,512),p_actor_user_id,p_event_at) ON CONFLICT(event_key) DO NOTHING;
 RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_communication_channel_preference(text,text,text,text,text,text,text,text,timestamptz,text,uuid) TO service_role;
INSERT INTO public.communication_channel_preferences(channel,provider_code,provider_account_id,external_contact_id,purpose,preference_status,preference_source,effective_at,last_event_key)
SELECT 'whatsapp','meta_whatsapp',provider_account_id,external_contact_id,'support',preference_status,'customer_message',effective_at,'legacy-wa:'||id::text FROM public.communication_whatsapp_preferences
ON CONFLICT(channel,provider_code,provider_account_id,external_contact_id,purpose) DO NOTHING;
INSERT INTO public.communication_channel_preference_events(preference_id,event_key,channel,provider_code,purpose,event_type,event_source,event_at)
SELECT p.id,'legacy-wa-event:'||e.provider_event_id,'whatsapp','meta_whatsapp','support',e.event_type,'customer_message',e.event_at
FROM public.communication_whatsapp_preference_events e JOIN public.communication_whatsapp_preferences w ON w.id=e.preference_id
JOIN public.communication_channel_preferences p ON p.channel='whatsapp' AND p.provider_code='meta_whatsapp' AND p.provider_account_id=w.provider_account_id AND p.external_contact_id=w.external_contact_id AND p.purpose='support'
ON CONFLICT(event_key) DO NOTHING;
COMMENT ON TABLE public.communication_channel_preferences IS 'Private current preferences by channel and purpose. Support and marketing are separate; transactional and security notices are outside these scopes.';
COMMENT ON TABLE public.communication_channel_preference_events IS 'Private append-only evidence ledger for channel- and purpose-specific preference changes.';
COMMIT;
