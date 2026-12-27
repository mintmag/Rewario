-- ============================================================
-- REWARIO
-- MIGRATION 20261226120000
-- STATE-WIDE CUSTOMER LAUNCH CONTROL
-- ============================================================
-- State (or equivalent first-level territory, including the FCT) is
-- the customer-facing activation boundary. Cities remain operational
-- metadata only. Digital and physical readiness are separate approvals,
-- but customers see one joint state launch decision.
--
-- This migration creates a fail-closed control plane. No state is
-- activated by this migration and existing global service switches
-- remain independently authoritative.

BEGIN;

CREATE TABLE IF NOT EXISTS private.state_customer_launch (
    state_id UUID PRIMARY KEY REFERENCES public.states(id) ON DELETE RESTRICT,
    country_code CHAR(2) NOT NULL,
    state_code TEXT NOT NULL,
    launch_state TEXT NOT NULL DEFAULT 'disabled'
        CHECK (launch_state IN ('disabled', 'enabled', 'paused')),
    digital_redemption_ready BOOLEAN NOT NULL DEFAULT FALSE,
    digital_readiness_note TEXT,
    digital_verified_at TIMESTAMPTZ,
    surprises_fulfilment_ready BOOLEAN NOT NULL DEFAULT FALSE,
    surprises_readiness_note TEXT,
    surprises_verified_at TIMESTAMPTZ,
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_by UUID,
    internal_reason TEXT NOT NULL DEFAULT 'Initial safe default.',
    CONSTRAINT state_launch_code_unique UNIQUE (country_code, state_code),
    CONSTRAINT state_launch_notes_length CHECK (
      (digital_readiness_note IS NULL OR pg_catalog.length(digital_readiness_note) <= 2000)
      AND (surprises_readiness_note IS NULL OR pg_catalog.length(surprises_readiness_note) <= 2000)
      AND pg_catalog.length(pg_catalog.btrim(internal_reason)) BETWEEN 1 AND 1000
    ),
    CONSTRAINT state_launch_verification_consistency CHECK (
      (digital_redemption_ready = FALSE AND digital_verified_at IS NULL)
      OR (digital_redemption_ready = TRUE AND digital_verified_at IS NOT NULL)
    ),
    CONSTRAINT state_launch_surprises_verification_consistency CHECK (
      (surprises_fulfilment_ready = FALSE AND surprises_verified_at IS NULL)
      OR (surprises_fulfilment_ready = TRUE AND surprises_verified_at IS NOT NULL)
    ),
    CONSTRAINT state_launch_joint_readiness CHECK (
      launch_state <> 'enabled'
      OR (digital_redemption_ready = TRUE AND surprises_fulfilment_ready = TRUE)
    )
);

INSERT INTO private.state_customer_launch (state_id, country_code, state_code)
SELECT s.id, c.iso2, s.code
FROM public.states s
JOIN public.countries c ON c.id = s.country_id
ON CONFLICT (state_id) DO NOTHING;

REVOKE ALL ON TABLE private.state_customer_launch
FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS private.state_customer_launch_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    state_id UUID NOT NULL REFERENCES public.states(id) ON DELETE RESTRICT,
    country_code CHAR(2) NOT NULL,
    state_code TEXT NOT NULL,
    previous_state TEXT NOT NULL,
    new_state TEXT NOT NULL,
    previous_digital_ready BOOLEAN NOT NULL,
    new_digital_ready BOOLEAN NOT NULL,
    previous_surprises_ready BOOLEAN NOT NULL,
    new_surprises_ready BOOLEAN NOT NULL,
    actor_user_id UUID NOT NULL,
    actor_role_snapshot TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 1 AND 1000),
    configuration_version BIGINT NOT NULL,
    idempotency_key UUID NOT NULL,
    request_id TEXT,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    UNIQUE (state_id, configuration_version),
    UNIQUE (actor_user_id, idempotency_key)
);

REVOKE ALL ON TABLE private.state_customer_launch_events
FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE private.state_customer_launch ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.state_customer_launch_events ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.prevent_state_launch_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'State launch event history is append-only.'
    USING ERRCODE = '55000';
END;
$function$;

REVOKE ALL ON FUNCTION private.prevent_state_launch_event_mutation()
FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS state_customer_launch_events_immutable
ON private.state_customer_launch_events;
CREATE TRIGGER state_customer_launch_events_immutable
BEFORE UPDATE OR DELETE ON private.state_customer_launch_events
FOR EACH ROW EXECUTE FUNCTION private.prevent_state_launch_event_mutation();

DROP TRIGGER IF EXISTS state_customer_launch_events_no_truncate
ON private.state_customer_launch_events;
CREATE TRIGGER state_customer_launch_events_no_truncate
BEFORE TRUNCATE ON private.state_customer_launch_events
FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_state_launch_event_mutation();

CREATE OR REPLACE FUNCTION public.get_state_customer_launch_status(
  p_country_code TEXT,
  p_state_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_result JSONB;
BEGIN
  SELECT pg_catalog.jsonb_build_object(
    'country_code', c.iso2,
    'state_code', s.code,
    'state_name', s.name,
    'launch_state', COALESCE(l.launch_state, 'disabled'),
    'available', COALESCE(l.launch_state = 'enabled'
      AND l.digital_redemption_ready AND l.surprises_fulfilment_ready, FALSE),
    'version', COALESCE(l.version, 0)
  )
  INTO v_result
  FROM public.states s
  JOIN public.countries c ON c.id = s.country_id
  LEFT JOIN private.state_customer_launch l ON l.state_id = s.id
  WHERE c.iso2 = pg_catalog.upper(pg_catalog.btrim(p_country_code))
    AND s.code = pg_catalog.upper(pg_catalog.btrim(p_state_code))
    AND c.is_active = TRUE
    AND s.is_active = TRUE;

  RETURN COALESCE(v_result, pg_catalog.jsonb_build_object(
    'country_code', pg_catalog.upper(pg_catalog.btrim(p_country_code)),
    'state_code', pg_catalog.upper(pg_catalog.btrim(p_state_code)),
    'launch_state', 'disabled',
    'available', FALSE,
    'version', 0
  ));
END;
$function$;

-- The customer-facing status projection is consumed through trusted
-- server-side Edge Functions. Do not expose a SECURITY DEFINER RPC directly
-- to anon/authenticated PostgREST roles.
REVOKE ALL ON FUNCTION public.get_state_customer_launch_status(TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_state_customer_launch_status(TEXT, TEXT)
TO service_role;

CREATE OR REPLACE FUNCTION public.get_state_customer_launch_admin_list(
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_role TEXT;
  v_result JSONB;
BEGIN
  v_actor_role := private.service_launch_actor_role(p_actor_user_id);
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'State launch administration is not authorised.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'state_id', s.id,
      'country_code', c.iso2,
      'state_code', s.code,
      'state_name', s.name,
      'launch_state', COALESCE(l.launch_state, 'disabled'),
      'digital_redemption_ready', COALESCE(l.digital_redemption_ready, FALSE),
      'digital_readiness_note', l.digital_readiness_note,
      'digital_verified_at', l.digital_verified_at,
      'surprises_fulfilment_ready', COALESCE(l.surprises_fulfilment_ready, FALSE),
      'surprises_readiness_note', l.surprises_readiness_note,
      'surprises_verified_at', l.surprises_verified_at,
      'version', COALESCE(l.version, 1),
      'updated_at', l.updated_at,
      'updated_by', l.updated_by,
      'internal_reason', l.internal_reason
    ) ORDER BY c.iso2, s.name
  ), '[]'::JSONB)
  INTO v_result
  FROM public.states s
  JOIN public.countries c ON c.id = s.country_id
  LEFT JOIN private.state_customer_launch l ON l.state_id = s.id
  WHERE c.is_active = TRUE;

  RETURN pg_catalog.jsonb_build_object('states', v_result);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_state_customer_launch_admin_list(UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_state_customer_launch_admin_list(UUID)
TO service_role;

CREATE OR REPLACE FUNCTION public.change_state_customer_launch(
  p_state_id UUID,
  p_requested_state TEXT,
  p_digital_ready BOOLEAN,
  p_digital_note TEXT,
  p_surprises_ready BOOLEAN,
  p_surprises_note TEXT,
  p_reason TEXT,
  p_expected_version BIGINT,
  p_idempotency_key UUID,
  p_actor_user_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_role TEXT;
  v_state RECORD;
  v_before private.state_customer_launch%ROWTYPE;
  v_next_version BIGINT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_result JSONB;
BEGIN
  IF p_requested_state NOT IN ('disabled', 'enabled', 'paused')
     OR p_digital_ready IS NULL OR p_surprises_ready IS NULL
     OR p_expected_version IS NULL OR p_expected_version < 0
     OR p_idempotency_key IS NULL OR p_actor_user_id IS NULL
     OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 1000
     OR (p_digital_note IS NOT NULL AND pg_catalog.length(p_digital_note) > 2000)
     OR (p_surprises_note IS NOT NULL AND pg_catalog.length(p_surprises_note) > 2000) THEN
    RAISE EXCEPTION 'Invalid state launch request.'
      USING ERRCODE = '22023';
  END IF;

  v_actor_role := private.service_launch_actor_role(p_actor_user_id);
  IF v_actor_role IS NULL THEN
    RAISE EXCEPTION 'State launch administration is not authorised.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.id, s.code, s.name, c.iso2
  INTO v_state
  FROM public.states s JOIN public.countries c ON c.id = s.country_id
  WHERE s.id = p_state_id AND s.is_active = TRUE AND c.is_active = TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected state or territory is not active in the location directory.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.state_customer_launch (state_id, country_code, state_code)
  VALUES (p_state_id, v_state.iso2, v_state.code)
  ON CONFLICT (state_id) DO NOTHING;

  SELECT * INTO v_before
  FROM private.state_customer_launch
  WHERE state_id = p_state_id
  FOR UPDATE;

  IF v_before.version <> p_expected_version THEN
    RAISE EXCEPTION 'The state launch configuration changed. Refresh and try again.'
      USING ERRCODE = '40001';
  END IF;

  IF p_requested_state = 'enabled' AND NOT (p_digital_ready AND p_surprises_ready) THEN
    RAISE EXCEPTION 'A state can only launch when both digital redemption and statewide Surprises fulfilment are approved.'
      USING ERRCODE = '55000';
  END IF;

  IF p_requested_state = 'enabled' AND (
    p_digital_note IS NULL OR pg_catalog.length(pg_catalog.btrim(p_digital_note)) < 8
    OR p_surprises_note IS NULL OR pg_catalog.length(pg_catalog.btrim(p_surprises_note)) < 8
  ) THEN
    RAISE EXCEPTION 'Record evidence notes for both digital and statewide physical readiness before activation.'
      USING ERRCODE = '55000';
  END IF;

  -- Readiness notes are not a substitute for live operational configuration.
  -- Require at least one currently eligible merchant redemption listing in
  -- the state before the digital-readiness approval can be activated.
  IF p_requested_state = 'enabled' AND NOT EXISTS (
    SELECT 1
    FROM public.marketplace_merchant_stores AS store
    JOIN public.cities AS city ON city.id = store.city_id
    JOIN public.marketplace_merchants AS merchant ON merchant.id = store.merchant_id
    JOIN public.marketplace_merchant_product_listings AS listing ON listing.store_id = store.id
    JOIN public.marketplace_products AS product ON product.id = listing.product_id
    WHERE city.state_id = p_state_id
      AND store.store_status = 'active'
      AND merchant.merchant_status = 'active'
      AND merchant.verification_status = 'verified'
      AND merchant.agreement_status = 'signed'
      AND listing.listing_status = 'published'
      AND listing.availability_status = 'available'
      AND listing.gift_order_supported = TRUE
      AND listing.retail_price_minor > 0
      AND listing.currency_code = 'NGN'
      AND listing.price_checked_at >= v_now - INTERVAL '24 hours'
      AND listing.availability_checked_at >= v_now - INTERVAL '24 hours'
      AND (listing.valid_until IS NULL OR listing.valid_until > v_now)
      AND product.product_status = 'published'
      AND product.is_gift_eligible = TRUE
  ) THEN
    RAISE EXCEPTION 'Digital readiness cannot be approved until the state has at least one active, verified merchant location with a fresh eligible redemption listing.'
      USING ERRCODE = '55000';
  END IF;

  -- Physical readiness requires a real statewide ("*") operating calendar,
  -- plus a statewide delivery zone with a live option and confirmed capacity.
  -- City-only schedules/zones cannot be used to activate a partial-state launch.
  IF p_requested_state = 'enabled' AND (
    NOT EXISTS (
      SELECT 1
      FROM public.surprise_delivery_state_schedules AS schedule
      WHERE schedule.country_code = v_state.iso2
        AND schedule.state_code = v_state.code
        AND schedule.city_code = '*'
        AND schedule.schedule_status = 'active'
    )
    OR NOT EXISTS (
      SELECT 1
      FROM public.surprise_delivery_zones AS zone
      JOIN public.surprise_delivery_zone_options AS zone_option
        ON zone_option.delivery_zone_id = zone.id
      JOIN public.surprise_delivery_options AS delivery_option
        ON delivery_option.id = zone_option.delivery_option_id
      WHERE zone.country_code = v_state.iso2
        AND zone.state_code = v_state.code
        AND COALESCE(NULLIF(pg_catalog.btrim(zone.city_code), ''), '*') = '*'
        AND zone.zone_status = 'active'
        AND zone_option.is_available = TRUE
        AND zone_option.capacity_confirmed = TRUE
        AND delivery_option.option_status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'Surprises readiness cannot be approved until an active statewide delivery zone, confirmed capacity and statewide operating calendar are configured.'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.state_customer_launch_events
    WHERE actor_user_id = p_actor_user_id AND idempotency_key = p_idempotency_key
  ) THEN
    RAISE EXCEPTION 'This idempotency key has already been used.'
      USING ERRCODE = '22023';
  END IF;

  v_next_version := v_before.version + 1;

  UPDATE private.state_customer_launch
  SET launch_state = p_requested_state,
      digital_redemption_ready = p_digital_ready,
      digital_readiness_note = NULLIF(pg_catalog.btrim(p_digital_note), ''),
      digital_verified_at = CASE WHEN p_digital_ready THEN v_now ELSE NULL END,
      surprises_fulfilment_ready = p_surprises_ready,
      surprises_readiness_note = NULLIF(pg_catalog.btrim(p_surprises_note), ''),
      surprises_verified_at = CASE WHEN p_surprises_ready THEN v_now ELSE NULL END,
      version = v_next_version,
      updated_at = v_now,
      updated_by = p_actor_user_id,
      internal_reason = pg_catalog.btrim(p_reason)
  WHERE state_id = p_state_id;

  INSERT INTO private.state_customer_launch_events (
    state_id, country_code, state_code,
    previous_state, new_state,
    previous_digital_ready, new_digital_ready,
    previous_surprises_ready, new_surprises_ready,
    actor_user_id, actor_role_snapshot, reason,
    configuration_version, idempotency_key, request_id
  ) VALUES (
    p_state_id, v_state.iso2, v_state.code,
    v_before.launch_state, p_requested_state,
    v_before.digital_redemption_ready, p_digital_ready,
    v_before.surprises_fulfilment_ready, p_surprises_ready,
    p_actor_user_id, v_actor_role, pg_catalog.btrim(p_reason),
    v_next_version, p_idempotency_key, p_request_id
  );

  v_result := pg_catalog.jsonb_build_object(
    'state_id', p_state_id,
    'country_code', v_state.iso2,
    'state_code', v_state.code,
    'state_name', v_state.name,
    'launch_state', p_requested_state,
    'available', p_requested_state = 'enabled' AND p_digital_ready AND p_surprises_ready,
    'digital_redemption_ready', p_digital_ready,
    'surprises_fulfilment_ready', p_surprises_ready,
    'version', v_next_version
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.change_state_customer_launch(
  UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, BIGINT, UUID, UUID, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_state_customer_launch(
  UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, BIGINT, UUID, UUID, TEXT
) TO service_role;

COMMENT ON TABLE private.state_customer_launch IS
'Private joint customer launch decision for each first-level territory. Cities are operational metadata, not customer activation gates.';
COMMENT ON TABLE private.state_customer_launch_events IS
'Append-only audit history of state-wide Digital Gifts and Surprises readiness and launch decisions.';
COMMENT ON FUNCTION public.get_state_customer_launch_status(TEXT, TEXT) IS
'Customer-safe state availability projection. A state is available only when the joint launch is enabled and both readiness approvals are true.';
COMMENT ON FUNCTION public.change_state_customer_launch(UUID, TEXT, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, BIGINT, UUID, UUID, TEXT) IS
'Global Super Admin or explicitly delegated launch administrator updates state readiness and the single joint customer launch state with optimistic versioning and append-only audit.';


-- Enforce the state decision again at the database transaction boundary.
-- Edge Functions perform friendly validation, but no future or alternate
-- service-role writer may bypass the joint state launch decision.
CREATE OR REPLACE FUNCTION private.require_state_customer_launch_enabled(
  p_country_code TEXT,
  p_state_code TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_launch_state TEXT;
  v_digital_ready BOOLEAN;
  v_surprises_ready BOOLEAN;
BEGIN
  SELECT launch.launch_state,
         launch.digital_redemption_ready,
         launch.surprises_fulfilment_ready
    INTO v_launch_state, v_digital_ready, v_surprises_ready
  FROM private.state_customer_launch AS launch
  JOIN public.states AS state ON state.id = launch.state_id
  JOIN public.countries AS country ON country.id = state.country_id
  WHERE country.iso2 = pg_catalog.upper(pg_catalog.btrim(p_country_code))
    AND state.code = pg_catalog.upper(pg_catalog.btrim(p_state_code))
    AND country.is_active = TRUE
    AND state.is_active = TRUE
  FOR SHARE OF launch;

  IF NOT FOUND
     OR v_launch_state IS DISTINCT FROM 'enabled'
     OR v_digital_ready IS DISTINCT FROM TRUE
     OR v_surprises_ready IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'The destination state is not accepting new Rewario customer transactions.'
      USING ERRCODE = '55000';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.require_state_customer_launch_enabled(TEXT, TEXT)
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.enforce_state_customer_launch_for_new_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_country_code TEXT;
  v_state_code TEXT;
BEGIN
  IF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'digital_gifts' THEN
    v_country_code := NEW.recipient_country_code;
    v_state_code := NEW.recipient_state_code;
  ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'surprise_orders' THEN
    v_country_code := COALESCE(NEW.delivery_country_code, NEW.country_code, 'NG');
    SELECT state.code
      INTO v_state_code
    FROM public.states AS state
    JOIN public.countries AS country ON country.id = state.country_id
    WHERE country.iso2 = pg_catalog.upper(pg_catalog.btrim(v_country_code))
      AND state.is_active = TRUE
      AND pg_catalog.upper(state.name) = pg_catalog.upper(pg_catalog.btrim(NEW.delivery_state))
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'Unexpected state launch trigger target.'
      USING ERRCODE = '55000';
  END IF;

  IF v_country_code IS NULL OR v_state_code IS NULL THEN
    RAISE EXCEPTION 'The transaction destination could not be resolved to an active state.'
      USING ERRCODE = '55000';
  END IF;

  PERFORM private.require_state_customer_launch_enabled(v_country_code, v_state_code);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_state_customer_launch_for_new_order()
FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS enforce_digital_gift_state_launch_on_insert
ON public.digital_gifts;
CREATE TRIGGER enforce_digital_gift_state_launch_on_insert
BEFORE INSERT ON public.digital_gifts
FOR EACH ROW
EXECUTE FUNCTION private.enforce_state_customer_launch_for_new_order();

DROP TRIGGER IF EXISTS enforce_surprise_order_state_launch_on_insert
ON public.surprise_orders;
CREATE TRIGGER enforce_surprise_order_state_launch_on_insert
BEFORE INSERT ON public.surprise_orders
FOR EACH ROW
EXECUTE FUNCTION private.enforce_state_customer_launch_for_new_order();

COMMENT ON FUNCTION private.require_state_customer_launch_enabled(TEXT, TEXT) IS
'Shared-locks and enforces the joint customer launch decision for a destination state at the database transaction boundary.';
COMMENT ON FUNCTION private.enforce_state_customer_launch_for_new_order() IS
'Fail-closed database trigger for new Digital Gift and Surprises order inserts. Existing gifts/orders and lifecycle updates are not blocked.';

DO $verification$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgname = 'enforce_digital_gift_state_launch_on_insert'
      AND tgrelid = 'public.digital_gifts'::regclass
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgname = 'enforce_surprise_order_state_launch_on_insert'
      AND tgrelid = 'public.surprise_orders'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'State launch verification failed: both customer transaction entry points must be protected.';
  END IF;
END;
$verification$;

COMMIT;
