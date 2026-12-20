-- ============================================================
-- REWARIO
-- MIGRATION 053
-- INDEPENDENT SERVICE LAUNCH CONFIGURATION
-- ============================================================
-- Both customer-facing services start disabled. This migration
-- creates the backend control plane only; it does not enable either
-- service or apply anything to a linked production project.

CREATE TABLE private.service_launch_config (
    service_code TEXT PRIMARY KEY
        CHECK (service_code IN ('digital_gift_cards', 'rewario_surprises')),
    launch_state TEXT NOT NULL
        CHECK (launch_state IN ('disabled', 'coming_soon', 'enabled', 'paused')),
    public_message TEXT,
    effective_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    updated_by UUID,
    internal_reason TEXT NOT NULL DEFAULT 'Initial safe default.',
    CONSTRAINT service_launch_public_message_length
        CHECK (public_message IS NULL OR pg_catalog.length(public_message) <= 300),
    CONSTRAINT service_launch_internal_reason_length
        CHECK (pg_catalog.length(pg_catalog.btrim(internal_reason)) BETWEEN 1 AND 1000)
);

INSERT INTO private.service_launch_config (
    service_code, launch_state, public_message, effective_at,
    version, updated_at, updated_by, internal_reason
)
VALUES
    ('digital_gift_cards', 'disabled', NULL, pg_catalog.now(), 1, pg_catalog.now(), NULL, 'Initial safe default; production launch requires explicit approval.'),
    ('rewario_surprises', 'disabled', NULL, pg_catalog.now(), 1, pg_catalog.now(), NULL, 'Initial safe default; production launch requires explicit approval.')
ON CONFLICT (service_code) DO NOTHING;

-- An administrator must not be able to enable a service until every
-- relevant transaction entry point has been fenced by the authoritative
-- server-side state check. Readiness is fail-closed and migration-owned.
CREATE TABLE private.service_launch_readiness (
    service_code TEXT PRIMARY KEY
        REFERENCES private.service_launch_config(service_code) ON DELETE RESTRICT,
    enforcement_ready BOOLEAN NOT NULL DEFAULT FALSE,
    enforcement_version TEXT,
    verified_at TIMESTAMPTZ,
    internal_notes TEXT,
    CONSTRAINT service_launch_readiness_consistency
        CHECK (
            (enforcement_ready = FALSE AND verified_at IS NULL)
            OR
            (enforcement_ready = TRUE AND verified_at IS NOT NULL
             AND enforcement_version IS NOT NULL)
        )
);

INSERT INTO private.service_launch_readiness (service_code)
VALUES ('digital_gift_cards'), ('rewario_surprises')
ON CONFLICT (service_code) DO NOTHING;

CREATE TABLE private.service_launch_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_code TEXT NOT NULL
        REFERENCES private.service_launch_config(service_code) ON DELETE RESTRICT,
    previous_state TEXT NOT NULL
        CHECK (previous_state IN ('disabled', 'coming_soon', 'enabled', 'paused')),
    new_state TEXT NOT NULL
        CHECK (new_state IN ('disabled', 'coming_soon', 'enabled', 'paused')),
    actor_user_id UUID NOT NULL,
    actor_role_snapshot TEXT NOT NULL
        CHECK (actor_role_snapshot IN ('super_admin', 'delegated_admin')),
    reason TEXT NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 1 AND 1000),
    configuration_version BIGINT NOT NULL CHECK (configuration_version > 1),
    idempotency_key UUID NOT NULL,
    request_id TEXT,
    administrative_activity_id UUID,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT service_launch_event_version_unique
        UNIQUE (service_code, configuration_version),
    CONSTRAINT service_launch_event_idempotency_unique
        UNIQUE (actor_user_id, idempotency_key)
);

CREATE TABLE private.service_launch_idempotency (
    actor_user_id UUID NOT NULL,
    idempotency_key UUID NOT NULL,
    service_code TEXT NOT NULL
        CHECK (service_code IN ('digital_gift_cards', 'rewario_surprises')),
    requested_state TEXT NOT NULL
        CHECK (requested_state IN ('disabled', 'coming_soon', 'enabled', 'paused')),
    reason TEXT NOT NULL,
    expected_version BIGINT NOT NULL,
    result JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
    completed_at TIMESTAMPTZ,
    PRIMARY KEY (actor_user_id, idempotency_key),
    CONSTRAINT service_launch_idempotency_result_object
        CHECK (result IS NULL OR pg_catalog.jsonb_typeof(result) = 'object')
);

REVOKE ALL ON TABLE
    private.service_launch_config,
    private.service_launch_readiness,
    private.service_launch_events,
    private.service_launch_idempotency
FROM PUBLIC, anon, authenticated, service_role;

-- No ordinary role can directly read or mutate service configuration,
-- event history or idempotency records. Access is through the functions below.

INSERT INTO public.permissions (permission_key, description)
VALUES (
    'manage_service_launch_state',
    'Independently change the production launch state of Digital Gift Cards and Rewario Surprises.'
)
ON CONFLICT (permission_key) DO NOTHING;

-- The super-admin role receives this permission. Delegation is an
-- explicit, expiring global user_permissions assignment, never inherited
-- from regional, marketplace, fulfilment or partner roles.
INSERT INTO public.role_permissions (role_key, permission_key)
VALUES ('super_admin', 'manage_service_launch_state')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE OR REPLACE FUNCTION private.prevent_service_launch_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION 'Service launch event history is append-only.'
        USING ERRCODE = '55000';
END;
$function$;

REVOKE ALL ON FUNCTION private.prevent_service_launch_event_mutation()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER service_launch_events_no_update_delete
BEFORE UPDATE OR DELETE ON private.service_launch_events
FOR EACH ROW
EXECUTE FUNCTION private.prevent_service_launch_event_mutation();

CREATE TRIGGER service_launch_events_no_truncate
BEFORE TRUNCATE ON private.service_launch_events
FOR EACH STATEMENT
EXECUTE FUNCTION private.prevent_service_launch_event_mutation();

CREATE OR REPLACE FUNCTION private.service_launch_actor_role(
    p_actor_user_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_role TEXT;
BEGIN
    IF p_actor_user_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM auth.users AS u
        WHERE u.id = p_actor_user_id
    ) THEN
        RETURN NULL;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.user_roles AS ur
        JOIN public.role_permissions AS rp
          ON rp.role_key = ur.role_key
        WHERE ur.user_id = p_actor_user_id
          AND ur.role_key = 'super_admin'
          AND ur.scope_type = 'global'
          AND ur.scope_id = '*'
          AND rp.permission_key = 'manage_service_launch_state'
    ) THEN
        RETURN 'super_admin';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.user_permissions AS up
        JOIN public.user_roles AS grantor_role
          ON grantor_role.user_id = up.granted_by
         AND grantor_role.role_key = 'super_admin'
         AND grantor_role.scope_type = 'global'
         AND grantor_role.scope_id = '*'
        WHERE up.user_id = p_actor_user_id
          AND up.permission_key = 'manage_service_launch_state'
          AND up.scope_type = 'global'
          AND up.scope_id = '*'
          AND (up.expires_at IS NULL OR up.expires_at > pg_catalog.now())
    ) THEN
        RETURN 'delegated_admin';
    END IF;

    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.service_launch_actor_role(UUID)
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_service_launch_status()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT pg_catalog.jsonb_build_object(
        'services',
        COALESCE(
            pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'service_code', c.service_code,
                    'public_state', c.launch_state,
                    'public_message', c.public_message,
                    'effective_at', c.effective_at,
                    'version', c.version
                )
                ORDER BY c.service_code
            ),
            '[]'::JSONB
        )
    )
    FROM private.service_launch_config AS c;
$function$;

REVOKE ALL ON FUNCTION public.get_service_launch_status()
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_service_launch_status()
TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_service_launch_admin_state(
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
        RAISE EXCEPTION 'Service launch administration is not authorised.'
            USING ERRCODE = '42501';
    END IF;

    SELECT pg_catalog.jsonb_build_object(
        'services',
        COALESCE(
            pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'service_code', c.service_code,
                    'launch_state', c.launch_state,
                    'public_message', c.public_message,
                    'effective_at', c.effective_at,
                    'version', c.version,
                    'updated_at', c.updated_at,
                    'updated_by', c.updated_by,
                    'internal_reason', c.internal_reason,
                    'enforcement_ready', r.enforcement_ready,
                    'enforcement_version', r.enforcement_version,
                    'enforcement_verified_at', r.verified_at
                )
                ORDER BY c.service_code
            ),
            '[]'::JSONB
        )
    )
    INTO v_result
    FROM private.service_launch_config AS c
    JOIN private.service_launch_readiness AS r USING (service_code);

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_service_launch_admin_state(UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_launch_admin_state(UUID)
TO service_role;

CREATE OR REPLACE FUNCTION public.change_service_launch_state(
    p_service_code TEXT,
    p_requested_state TEXT,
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
    v_config private.service_launch_config%ROWTYPE;
    v_idempotency private.service_launch_idempotency%ROWTYPE;
    v_next_version BIGINT;
    v_activity_id UUID;
    v_result JSONB;
BEGIN
    IF p_service_code NOT IN ('digital_gift_cards', 'rewario_surprises') THEN
        RAISE EXCEPTION 'Unknown service code.'
            USING ERRCODE = '22023';
    END IF;

    IF p_requested_state NOT IN ('disabled', 'coming_soon', 'enabled', 'paused') THEN
        RAISE EXCEPTION 'Invalid service launch state.'
            USING ERRCODE = '22023';
    END IF;

    IF p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 1000 THEN
        RAISE EXCEPTION 'A reason between 1 and 1000 characters is required.'
            USING ERRCODE = '22023';
    END IF;

    IF p_expected_version IS NULL OR p_expected_version < 1
       OR p_idempotency_key IS NULL OR p_actor_user_id IS NULL THEN
        RAISE EXCEPTION 'The expected version, idempotency key and authenticated actor are required.'
            USING ERRCODE = '22023';
    END IF;

    v_actor_role := private.service_launch_actor_role(p_actor_user_id);
    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Service launch administration is not authorised.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO private.service_launch_idempotency (
        actor_user_id, idempotency_key, service_code,
        requested_state, reason, expected_version
    )
    VALUES (
        p_actor_user_id, p_idempotency_key, p_service_code,
        p_requested_state, pg_catalog.btrim(p_reason), p_expected_version
    )
    ON CONFLICT (actor_user_id, idempotency_key) DO NOTHING;

    SELECT *
    INTO v_idempotency
    FROM private.service_launch_idempotency
    WHERE actor_user_id = p_actor_user_id
      AND idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF v_idempotency.service_code <> p_service_code
       OR v_idempotency.requested_state <> p_requested_state
       OR v_idempotency.reason <> pg_catalog.btrim(p_reason)
       OR v_idempotency.expected_version <> p_expected_version THEN
        RAISE EXCEPTION 'Idempotency key was already used for a different request.'
            USING ERRCODE = '22023';
    END IF;

    IF v_idempotency.result IS NOT NULL THEN
        RETURN v_idempotency.result || pg_catalog.jsonb_build_object('replayed', TRUE);
    END IF;

    SELECT *
    INTO v_config
    FROM private.service_launch_config
    WHERE service_code = p_service_code
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Service launch configuration is missing.'
            USING ERRCODE = '55000';
    END IF;

    IF v_config.version <> p_expected_version THEN
        RAISE EXCEPTION 'The service configuration changed. Refresh and try again.'
            USING ERRCODE = '40001';
    END IF;

    IF p_requested_state = 'enabled' AND NOT EXISTS (
        SELECT 1
        FROM private.service_launch_readiness AS readiness
        WHERE readiness.service_code = p_service_code
          AND readiness.enforcement_ready = TRUE
          AND readiness.enforcement_version IS NOT NULL
          AND readiness.verified_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'This service cannot be enabled until all transaction entry points enforce the authoritative launch state.'
            USING ERRCODE = '55000';
    END IF;

    IF v_config.launch_state = p_requested_state THEN
        v_result := pg_catalog.jsonb_build_object(
            'service_code', v_config.service_code,
            'launch_state', v_config.launch_state,
            'version', v_config.version,
            'unchanged', TRUE,
            'replayed', FALSE
        );

        UPDATE private.service_launch_idempotency
        SET result = v_result, completed_at = pg_catalog.now()
        WHERE actor_user_id = p_actor_user_id
          AND idempotency_key = p_idempotency_key;

        RETURN v_result;
    END IF;

    v_next_version := v_config.version + 1;

    UPDATE private.service_launch_config
    SET launch_state = p_requested_state,
        effective_at = pg_catalog.now(),
        version = v_next_version,
        updated_at = pg_catalog.now(),
        updated_by = p_actor_user_id,
        internal_reason = pg_catalog.btrim(p_reason)
    WHERE service_code = p_service_code;

    v_activity_id := public.record_admin_activity(
        p_admin_user_id := p_actor_user_id,
        p_admin_role_snapshot := v_actor_role,
        p_admin_scope_snapshot := pg_catalog.jsonb_build_object(
            'scope_type', 'global',
            'scope_id', '*'
        ),
        p_activity_type := 'update',
        p_module_name := 'service_launch_configuration',
        p_target_type := 'service',
        p_target_id := p_service_code,
        p_change_summary := pg_catalog.btrim(p_reason),
        p_before_snapshot := pg_catalog.jsonb_build_object(
            'service_code', p_service_code,
            'launch_state', v_config.launch_state,
            'version', v_config.version
        ),
        p_after_snapshot := pg_catalog.jsonb_build_object(
            'service_code', p_service_code,
            'launch_state', p_requested_state,
            'version', v_next_version
        ),
        p_request_id := p_request_id,
        p_correlation_id := p_idempotency_key::TEXT,
        p_metadata := pg_catalog.jsonb_build_object(
            'configuration_version', v_next_version,
            'idempotency_key', p_idempotency_key::TEXT
        )
    );

    INSERT INTO private.service_launch_events (
        service_code, previous_state, new_state,
        actor_user_id, actor_role_snapshot, reason,
        configuration_version, idempotency_key, request_id,
        administrative_activity_id
    )
    VALUES (
        p_service_code, v_config.launch_state, p_requested_state,
        p_actor_user_id, v_actor_role, pg_catalog.btrim(p_reason),
        v_next_version, p_idempotency_key, p_request_id,
        v_activity_id
    );

    v_result := pg_catalog.jsonb_build_object(
        'service_code', p_service_code,
        'launch_state', p_requested_state,
        'version', v_next_version,
        'unchanged', FALSE,
        'replayed', FALSE,
        'administrative_activity_id', v_activity_id
    );

    UPDATE private.service_launch_idempotency
    SET result = v_result, completed_at = pg_catalog.now()
    WHERE actor_user_id = p_actor_user_id
      AND idempotency_key = p_idempotency_key;

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.change_service_launch_state(
    TEXT, TEXT, TEXT, BIGINT, UUID, UUID, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_service_launch_state(
    TEXT, TEXT, TEXT, BIGINT, UUID, UUID, TEXT
) TO service_role;

COMMENT ON TABLE private.service_launch_config IS
'Private authoritative launch states for Digital Gift Cards and Rewario Surprises. Both services are seeded disabled.';
COMMENT ON TABLE private.service_launch_events IS
'Append-only history of independently approved service launch state changes.';
COMMENT ON TABLE private.service_launch_idempotency IS
'Private idempotency records for administrative service launch state changes.';
COMMENT ON FUNCTION public.get_service_launch_status() IS
'Returns only the customer-safe public state projection for the two known Rewario services.';
COMMENT ON FUNCTION public.change_service_launch_state(TEXT, TEXT, TEXT, BIGINT, UUID, UUID, TEXT) IS
'Service-role-only atomic launch-state mutation. Rechecks server-side permissions, expected version and idempotency, and writes immutable event plus administrative audit in one transaction.';

DO $verification$
BEGIN
    IF (SELECT pg_catalog.count(*) FROM private.service_launch_config) <> 2
       OR EXISTS (
           SELECT 1 FROM private.service_launch_config
           WHERE launch_state <> 'disabled' OR version <> 1
       ) THEN
        RAISE EXCEPTION 'Migration 053 verification failed: both services must start disabled at version 1.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.role_permissions
        WHERE role_key = 'super_admin'
          AND permission_key = 'manage_service_launch_state'
    ) THEN
        RAISE EXCEPTION 'Migration 053 verification failed: super_admin permission seed is missing.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon', 'public.change_service_launch_state(text,text,text,bigint,uuid,uuid,text)', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated', 'public.change_service_launch_state(text,text,text,bigint,uuid,uuid,text)', 'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role', 'public.change_service_launch_state(text,text,text,bigint,uuid,uuid,text)', 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 053 verification failed: mutation RPC execution grants are incorrect.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon', 'public.get_service_launch_admin_state(uuid)', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated', 'public.get_service_launch_admin_state(uuid)', 'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role', 'public.get_service_launch_admin_state(uuid)', 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 053 verification failed: admin read RPC execution grants are incorrect.';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'anon', 'public.get_service_launch_status()', 'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'authenticated', 'public.get_service_launch_status()', 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 053 verification failed: public projection is not readable.';
    END IF;
END;
$verification$;
