-- Rewario migration 098: secure, audited primary payment gateway switching.
BEGIN;

CREATE TABLE IF NOT EXISTS public.payment_provider_routing_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  provider_config_id uuid NOT NULL REFERENCES public.payment_provider_configs(id) ON DELETE RESTRICT,
  previous_primary_config_id uuid REFERENCES public.payment_provider_configs(id) ON DELETE RESTRICT,
  country_id uuid NOT NULL REFERENCES public.countries(id) ON DELETE RESTRICT,
  currency_code char(3) NOT NULL REFERENCES public.currencies(currency_code) ON DELETE RESTRICT,
  payment_method text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 20 AND 1000),
  action_code text NOT NULL DEFAULT 'primary_switched' CHECK (action_code IN ('primary_switched','route_enabled','route_disabled')),
  previous_enabled boolean,
  new_enabled boolean,
  request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT payment_provider_routing_audit_request_unique UNIQUE(actor_user_id, request_id)
);

ALTER TABLE public.payment_provider_routing_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_provider_routing_audit FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.payment_provider_routing_audit TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_payment_provider_routing_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  RAISE EXCEPTION 'Payment provider routing audit records are append-only.'
    USING ERRCODE = '55000';
END;
$fn$;

DROP TRIGGER IF EXISTS payment_provider_routing_audit_immutable
  ON public.payment_provider_routing_audit;
CREATE TRIGGER payment_provider_routing_audit_immutable
BEFORE UPDATE OR DELETE ON public.payment_provider_routing_audit
FOR EACH ROW EXECUTE FUNCTION private.prevent_payment_provider_routing_audit_mutation();

CREATE OR REPLACE FUNCTION public.admin_set_primary_payment_route(
  p_actor_user_id uuid,
  p_provider_config_id uuid,
  p_reason text,
  p_request_id text,
  p_expected_updated_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_target public.payment_provider_configs%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_previous_id uuid;
  v_previous_updated_at timestamptz;
  v_existing public.payment_provider_routing_audit%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL OR p_provider_config_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 20
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) > 1000
     OR p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9._:-]{8,160}$' THEN
    RAISE EXCEPTION 'Invalid payment route change request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM public.payment_provider_routing_audit
  WHERE actor_user_id = p_actor_user_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.provider_config_id <> p_provider_config_id
       OR v_existing.reason <> pg_catalog.btrim(p_reason)
       OR v_existing.action_code <> 'primary_switched' THEN
      RAISE EXCEPTION 'Request identifier was reused for a different payment route change.'
        USING ERRCODE = '23505';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'provider_config_id', v_existing.provider_config_id,
      'country_id', v_existing.country_id,
      'currency_code', v_existing.currency_code,
      'payment_method', v_existing.payment_method,
      'already_applied', true
    );
  END IF;

  SELECT * INTO v_target
  FROM public.payment_provider_configs
  WHERE id = p_provider_config_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment route not found.' USING ERRCODE = 'P0002'; END IF;

  IF v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Payment route changed since it was loaded.' USING ERRCODE = '40001';
  END IF;
  IF NOT v_target.is_enabled OR v_target.maintenance_mode THEN
    RAISE EXCEPTION 'Only an enabled, non-maintenance payment route can become primary.'
      USING ERRCODE = '55000';
  END IF;

  SELECT * INTO v_provider
  FROM public.payment_providers
  WHERE id = v_target.provider_id
  FOR SHARE;
  IF NOT FOUND OR NOT v_provider.is_active OR v_provider.maintenance_mode
     OR NOT v_provider.supports_collections THEN
    RAISE EXCEPTION 'The selected gateway is inactive, under maintenance, or cannot collect payments.'
      USING ERRCODE = '55000';
  END IF;

  SELECT id, updated_at INTO v_previous_id, v_previous_updated_at
  FROM public.payment_provider_configs
  WHERE country_id = v_target.country_id
    AND currency_code = v_target.currency_code
    AND payment_method = v_target.payment_method
    AND is_primary = true
  FOR UPDATE;

  -- Clear the old primary first to satisfy the unique partial index.
  UPDATE public.payment_provider_configs
  SET is_primary = false
  WHERE country_id = v_target.country_id
    AND currency_code = v_target.currency_code
    AND payment_method = v_target.payment_method
    AND is_primary = true
    AND id <> v_target.id;

  UPDATE public.payment_provider_configs
  SET is_primary = true
  WHERE id = v_target.id;

  INSERT INTO public.payment_provider_routing_audit (
    actor_user_id, provider_config_id, previous_primary_config_id,
    country_id, currency_code, payment_method, reason, action_code, previous_enabled, new_enabled, request_id
  ) VALUES (
    p_actor_user_id, v_target.id, v_previous_id,
    v_target.country_id, v_target.currency_code, v_target.payment_method,
    pg_catalog.btrim(p_reason), 'primary_switched', v_target.is_enabled, v_target.is_enabled, p_request_id
  );

  RETURN pg_catalog.jsonb_build_object(
    'provider_config_id', v_target.id,
    'provider_id', v_target.provider_id,
    'country_id', v_target.country_id,
    'currency_code', v_target.currency_code,
    'payment_method', v_target.payment_method,
    'previous_primary_config_id', v_previous_id,
    'already_applied', false
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamptz)
  TO service_role;


CREATE OR REPLACE FUNCTION public.admin_set_payment_route_enabled(
  p_actor_user_id uuid,
  p_provider_config_id uuid,
  p_enabled boolean,
  p_reason text,
  p_request_id text,
  p_expected_updated_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_target public.payment_provider_configs%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_existing public.payment_provider_routing_audit%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL OR p_provider_config_id IS NULL OR p_enabled IS NULL
     OR p_expected_updated_at IS NULL
     OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 20
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) > 1000
     OR p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9._:-]{8,160}
  'Append-only audit of primary collection gateway changes. Contains no provider credentials.';
COMMENT ON FUNCTION public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamptz) IS
  'Service-role-only atomic primary route switch. Existing payment transactions retain their original provider configuration.';
COMMENT ON FUNCTION public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamptz) IS
  'Service-role-only audited route activation control. The primary route must be switched before it can be disabled.';

COMMIT;
 THEN
    RAISE EXCEPTION 'Invalid payment route enablement request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing FROM public.payment_provider_routing_audit
  WHERE actor_user_id = p_actor_user_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.provider_config_id <> p_provider_config_id
       OR v_existing.reason <> pg_catalog.btrim(p_reason)
       OR v_existing.action_code <> CASE WHEN p_enabled THEN 'route_enabled' ELSE 'route_disabled' END THEN
      RAISE EXCEPTION 'Request identifier was reused for a different payment route change.' USING ERRCODE = '23505';
    END IF;
    RETURN pg_catalog.jsonb_build_object('provider_config_id',v_existing.provider_config_id,'already_applied',true,'is_enabled',v_existing.new_enabled);
  END IF;

  SELECT * INTO v_target FROM public.payment_provider_configs
  WHERE id = p_provider_config_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment route not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Payment route changed since it was loaded.' USING ERRCODE = '40001';
  END IF;
  IF p_enabled THEN
    SELECT * INTO v_provider FROM public.payment_providers
    WHERE id = v_target.provider_id FOR SHARE;
    IF NOT FOUND OR NOT v_provider.is_active OR v_provider.maintenance_mode
       OR NOT v_provider.supports_collections THEN
      RAISE EXCEPTION 'The gateway is inactive, under maintenance, or cannot collect payments.' USING ERRCODE = '55000';
    END IF;
  ELSIF v_target.is_primary THEN
    RAISE EXCEPTION 'Switch the primary gateway before disabling this route.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.payment_provider_configs SET is_enabled = p_enabled WHERE id = v_target.id;
  INSERT INTO public.payment_provider_routing_audit (
    actor_user_id, provider_config_id, previous_primary_config_id,
    country_id, currency_code, payment_method, reason, action_code,
    previous_enabled, new_enabled, request_id
  ) VALUES (
    p_actor_user_id, v_target.id, NULL, v_target.country_id, v_target.currency_code,
    v_target.payment_method, pg_catalog.btrim(p_reason),
    CASE WHEN p_enabled THEN 'route_enabled' ELSE 'route_disabled' END,
    v_target.is_enabled, p_enabled, p_request_id
  );
  RETURN pg_catalog.jsonb_build_object(
    'provider_config_id',v_target.id,'is_enabled',p_enabled,
    'country_id',v_target.country_id,'currency_code',v_target.currency_code,
    'payment_method',v_target.payment_method,'already_applied',false
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_payment_route_enabled(uuid,uuid,boolean,text,text,timestamptz)
  TO service_role;

COMMENT ON TABLE public.payment_provider_routing_audit IS
  'Append-only audit of primary collection gateway changes. Contains no provider credentials.';
COMMENT ON FUNCTION public.admin_set_primary_payment_route(uuid,uuid,text,text,timestamptz) IS
  'Service-role-only atomic primary route switch. Existing payment transactions retain their original provider configuration.';

COMMIT;
