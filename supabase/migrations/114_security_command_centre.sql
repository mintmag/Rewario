-- ============================================================
-- REWARIO MIGRATION 114
-- SECURITY COMMAND CENTRE, APPEND-ONLY REVIEWS AND SUPER ADMIN ALERTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.security_event_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  security_event_id UUID NOT NULL REFERENCES public.security_events(id) ON DELETE RESTRICT,
  reviewer_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  review_status TEXT NOT NULL CHECK (review_status IN ('acknowledged','investigating','resolved','false_positive')),
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT security_review_note_length CHECK (review_note IS NULL OR length(review_note) <= 4000)
);

CREATE INDEX IF NOT EXISTS idx_security_event_reviews_event_created
  ON public.security_event_reviews (security_event_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.security_alert_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  security_event_id UUID NOT NULL REFERENCES public.security_events(id) ON DELETE RESTRICT,
  recipient_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app','email','sms')),
  delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK (delivery_status IN ('pending','delivered','failed','suppressed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at TIMESTAMPTZ,
  last_error_code TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  UNIQUE (security_event_id, recipient_user_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_security_alert_outbox_recipient
  ON public.security_alert_outbox (recipient_user_id, delivery_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_alert_outbox_pending
  ON public.security_alert_outbox (created_at)
  WHERE delivery_status = 'pending';

ALTER TABLE public.security_event_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_alert_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.security_event_reviews FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.security_alert_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.security_event_reviews TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.security_alert_outbox TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_security_review_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Security review history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS security_event_reviews_immutable ON public.security_event_reviews;
CREATE TRIGGER security_event_reviews_immutable
BEFORE UPDATE OR DELETE ON public.security_event_reviews
FOR EACH ROW EXECUTE FUNCTION private.prevent_security_review_mutation();

REVOKE ALL ON FUNCTION private.prevent_security_review_mutation() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.queue_super_admin_security_alerts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.severity IN ('high','critical')
     OR COALESCE(NEW.risk_score, 0) >= 75
     OR NEW.event_type IN (
       'privilege_escalation_attempt',
       'webhook_signature_failure',
       'invalid_access_token',
       'unauthorised_access_attempt'
     )
  THEN
    INSERT INTO public.security_alert_outbox (
      security_event_id, recipient_user_id, channel, delivery_status
    )
    SELECT NEW.id, ur.user_id, 'in_app', 'pending'
    FROM public.user_roles ur
    WHERE ur.role_key = 'super_admin'
      AND ur.scope_type = 'global'
      AND ur.scope_id = '*'
    ON CONFLICT (security_event_id, recipient_user_id, channel) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS security_event_queue_super_admin_alerts ON public.security_events;
CREATE TRIGGER security_event_queue_super_admin_alerts
AFTER INSERT ON public.security_events
FOR EACH ROW EXECUTE FUNCTION private.queue_super_admin_security_alerts();

REVOKE ALL ON FUNCTION private.queue_super_admin_security_alerts() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.security_event_reviews IS
'Append-only Super Admin investigation notes and dispositions for immutable security events.';
COMMENT ON TABLE public.security_alert_outbox IS
'Durable in-app security alert queue for the global Super Admin. External email/SMS delivery is a separate configured channel.';
