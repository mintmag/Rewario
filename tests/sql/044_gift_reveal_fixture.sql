-- Isolated PostgreSQL fixture for migration 044.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT USAGE ON SCHEMA auth TO service_role;
CREATE TABLE auth.users (id UUID PRIMARY KEY);

CREATE TABLE public.digital_gifts (
  id UUID PRIMARY KEY,
  gift_reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  remaining_value_minor BIGINT NOT NULL DEFAULT 50000,
  currency_code CHAR(3) NOT NULL DEFAULT 'NGN',
  currency_exponent SMALLINT NOT NULL DEFAULT 2,
  scheduled_delivery_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE public.gift_access_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id),
  recipient_user_id UUID REFERENCES auth.users(id),
  access_token_hash TEXT NOT NULL UNIQUE,
  session_scope TEXT NOT NULL,
  session_status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE public.gift_access_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id),
  attempt_type TEXT NOT NULL,
  attempt_result TEXT NOT NULL,
  recipient_user_id UUID REFERENCES auth.users(id),
  network_fingerprint_hash TEXT,
  device_fingerprint_hash TEXT,
  failure_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE public.gift_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id),
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_user_id UUID REFERENCES auth.users(id),
  event_visibility TEXT NOT NULL,
  event_source TEXT NOT NULL,
  description TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE FUNCTION private_fixture_status_transition()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.status='activated' AND NEW.status='delivered')
     OR (OLD.status='scheduled' AND NEW.status='delivered')
     OR (OLD.status='delivered' AND NEW.status='opened') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invalid fixture gift transition: % -> %', OLD.status, NEW.status;
END;
$$;
CREATE TRIGGER fixture_status_transition
BEFORE UPDATE OF status ON public.digital_gifts
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private_fixture_status_transition();

CREATE FUNCTION private_fixture_status_event()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.gift_events(gift_id,event_type,actor_type,event_visibility,event_source,description,metadata)
  VALUES(NEW.id,'gift_status_changed','system','internal','system','Gift status changed.',
    jsonb_build_object('previous_status',OLD.status,'new_status',NEW.status));
  RETURN NEW;
END;
$$;
CREATE TRIGGER fixture_status_event
AFTER UPDATE OF status ON public.digital_gifts
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private_fixture_status_event();
