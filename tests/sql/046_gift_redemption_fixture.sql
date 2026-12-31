CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT USAGE ON SCHEMA private TO service_role;

CREATE TABLE auth.users(id UUID PRIMARY KEY);
CREATE TABLE public.currencies(currency_code CHAR(3) PRIMARY KEY);

CREATE TABLE public.app_roles (
  role_key TEXT PRIMARY KEY,
  role_name TEXT NOT NULL,
  description TEXT,
  is_system_role BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE public.permissions (
  permission_key TEXT PRIMARY KEY,
  description TEXT NOT NULL
);
CREATE TABLE public.role_permissions (
  role_key TEXT NOT NULL REFERENCES public.app_roles(role_key) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES public.permissions(permission_key) ON DELETE CASCADE,
  PRIMARY KEY(role_key, permission_key)
);
INSERT INTO public.app_roles(role_key,role_name,is_system_role)
VALUES ('super_admin','Super Admin',TRUE),('fulfilment_manager','Fulfilment Manager',TRUE);

INSERT INTO public.currencies(currency_code) VALUES ('NGN');

CREATE TABLE public.digital_gifts (
  id UUID PRIMARY KEY,
  status TEXT NOT NULL,
  currency_code CHAR(3) NOT NULL,
  remaining_value_minor BIGINT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.gift_value_accounts (
  id UUID PRIMARY KEY,
  gift_id UUID NOT NULL UNIQUE REFERENCES public.digital_gifts(id),
  currency_code CHAR(3) NOT NULL REFERENCES public.currencies(currency_code),
  balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.gift_value_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.gift_value_accounts(id),
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id),
  currency_code CHAR(3) NOT NULL,
  entry_type TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  balance_after_minor BIGINT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  reference_type TEXT,
  reference_id UUID,
  description TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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

CREATE FUNCTION private.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.fixture_gift_status_transition()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='opened' AND NEW.status IN ('partially_redeemed','redeemed') THEN RETURN NEW; END IF;
  IF OLD.status='partially_redeemed' AND NEW.status='redeemed' THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Invalid fixture gift status transition: % -> %', OLD.status, NEW.status;
END;
$$;

CREATE TRIGGER fixture_gift_status_transition
BEFORE UPDATE OF status ON public.digital_gifts
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION public.fixture_gift_status_transition();
