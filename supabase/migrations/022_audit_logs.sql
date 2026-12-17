-- ============================================================
-- REWARIO
-- MIGRATION 022: AUDIT LOGS, SECURITY EVENTS AND ADMIN ACTIVITY
-- ============================================================

CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    event_category TEXT NOT NULL CHECK (
        event_category IN (
            'financial',
            'gift',
            'redemption',
            'marketplace',
            'merchant',
            'surprise',
            'delivery',
            'partner_service',
            'corporate',
            'reward',
            'support',
            'notification',
            'administration',
            'security',
            'authentication',
            'system',
            'integration',
            'other'
        )
    ),

    action TEXT NOT NULL,
    action_description TEXT,

    actor_type TEXT NOT NULL CHECK (
        actor_type IN (
            'customer',
            'admin',
            'staff',
            'merchant',
            'partner',
            'service',
            'system',
            'provider',
            'anonymous'
        )
    ),

    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_reference TEXT,
    actor_role_snapshot TEXT,
    actor_scope_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,

    target_type TEXT,
    target_id TEXT,

    related_entity_type TEXT,
    related_entity_id TEXT,

    result TEXT NOT NULL DEFAULT 'success' CHECK (
        result IN (
            'success',
            'failure',
            'denied',
            'pending',
            'reversed',
            'partially_completed'
        )
    ),

    request_id TEXT,
    correlation_id TEXT,
    idempotency_key TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT audit_action_not_empty
        CHECK (length(trim(action)) > 0),

    CONSTRAINT audit_metadata_object
        CHECK (jsonb_typeof(metadata) = 'object'),

    CONSTRAINT audit_actor_scope_object
        CHECK (jsonb_typeof(actor_scope_snapshot) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_occurred_at
    ON public.audit_logs (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_category
    ON public.audit_logs (event_category, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
    ON public.audit_logs (actor_user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_target
    ON public.audit_logs (target_type, target_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_correlation
    ON public.audit_logs (correlation_id)
    WHERE correlation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_audit_logs_request
    ON public.audit_logs (request_id)
    WHERE request_id IS NOT NULL;


-- ============================================================
-- 2. SECURITY EVENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.security_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    audit_log_id UUID NOT NULL UNIQUE
        REFERENCES public.audit_logs(id) ON DELETE RESTRICT,

    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'login_success',
            'login_failure',
            'logout',
            'mfa_enabled',
            'mfa_disabled',
            'mfa_failure',
            'password_reset_requested',
            'password_changed',
            'account_locked',
            'account_unlocked',
            'session_revoked',
            'suspicious_session',
            'privilege_escalation_attempt',
            'permission_denied',
            'unauthorised_access_attempt',
            'rate_limit_exceeded',
            'fraud_signal',
            'webhook_signature_failure',
            'invalid_access_token',
            'sensitive_data_access',
            'security_configuration_changed',
            'other'
        )
    ),

    severity TEXT NOT NULL DEFAULT 'low' CHECK (
        severity IN ('info', 'low', 'medium', 'high', 'critical')
    ),

    status TEXT NOT NULL DEFAULT 'recorded' CHECK (
        status IN (
            'recorded',
            'under_review',
            'confirmed',
            'false_positive',
            'resolved',
            'closed'
        )
    ),

    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    affected_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    source_type TEXT,
    source_reference TEXT,

    country_code CHAR(2),
    region_reference TEXT,

    risk_score SMALLINT CHECK (
        risk_score IS NULL OR risk_score BETWEEN 0 AND 100
    ),

    investigation_reference TEXT,
    resolution_summary TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT security_metadata_object
        CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_security_events_occurred
    ON public.security_events (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_severity
    ON public.security_events (severity, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_type
    ON public.security_events (event_type, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_actor
    ON public.security_events (actor_user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_affected_user
    ON public.security_events (affected_user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_status
    ON public.security_events (status, severity);


-- ============================================================
-- 3. ADMINISTRATIVE ACTIVITY LOGS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.administrative_activity_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    audit_log_id UUID NOT NULL UNIQUE
        REFERENCES public.audit_logs(id) ON DELETE RESTRICT,

    admin_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    admin_role_snapshot TEXT NOT NULL,
    admin_scope_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,

    activity_type TEXT NOT NULL CHECK (
        activity_type IN (
            'create',
            'update',
            'deactivate',
            'reactivate',
            'delete',
            'approve',
            'reject',
            'suspend',
            'restore',
            'assign',
            'revoke',
            'publish',
            'unpublish',
            'configure',
            'export',
            'view_sensitive',
            'financial_adjustment',
            'manual_override',
            'other'
        )
    ),

    module_name TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,

    approval_required BOOLEAN NOT NULL DEFAULT FALSE,
    approval_reference TEXT,

    change_summary TEXT,

    before_snapshot JSONB,
    after_snapshot JSONB,

    request_id TEXT,
    correlation_id TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT admin_scope_snapshot_object
        CHECK (jsonb_typeof(admin_scope_snapshot) = 'object'),

    CONSTRAINT admin_metadata_object
        CHECK (jsonb_typeof(metadata) = 'object'),

    CONSTRAINT admin_before_snapshot_object
        CHECK (
            before_snapshot IS NULL
            OR jsonb_typeof(before_snapshot) = 'object'
        ),

    CONSTRAINT admin_after_snapshot_object
        CHECK (
            after_snapshot IS NULL
            OR jsonb_typeof(after_snapshot) = 'object'
        ),

    CONSTRAINT admin_module_not_empty
        CHECK (length(trim(module_name)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_admin_activity_occurred
    ON public.administrative_activity_logs (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_activity_actor
    ON public.administrative_activity_logs (admin_user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_activity_module
    ON public.administrative_activity_logs (module_name, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_activity_target
    ON public.administrative_activity_logs (target_type, target_id);


-- ============================================================
-- 4. SENSITIVE AUDIT PAYLOAD DETECTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.audit_payload_is_safe(
    p_payload JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_item RECORD;
    v_key TEXT;
BEGIN
    IF p_payload IS NULL THEN
        RETURN TRUE;
    END IF;

    IF jsonb_typeof(p_payload) = 'object' THEN

        FOR v_item IN
            SELECT key, value
            FROM jsonb_each(p_payload)
        LOOP
            v_key := lower(v_item.key);

            IF v_key ~
                '(^|_)(password|passwd|pin|secret|token|api_key|apikey|authorization|cookie|private_message|redemption_code|credential|card_number|cvv)(_|$)'
            THEN
                RETURN FALSE;
            END IF;

            IF NOT private.audit_payload_is_safe(v_item.value) THEN
                RETURN FALSE;
            END IF;
        END LOOP;

    ELSIF jsonb_typeof(p_payload) = 'array' THEN

        FOR v_item IN
            SELECT value
            FROM jsonb_array_elements(p_payload)
        LOOP
            IF NOT private.audit_payload_is_safe(v_item.value) THEN
                RETURN FALSE;
            END IF;
        END LOOP;

    END IF;

    RETURN TRUE;
END;
$$;


-- ============================================================
-- 5. IMMUTABLE AUDIT RECORD PROTECTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.prevent_audit_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION
        'Audit records are immutable and cannot be updated or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS audit_logs_immutable
    ON public.audit_logs;

CREATE TRIGGER audit_logs_immutable
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW
EXECUTE FUNCTION private.prevent_audit_record_mutation();


DROP TRIGGER IF EXISTS security_events_immutable
    ON public.security_events;

CREATE TRIGGER security_events_immutable
BEFORE UPDATE OR DELETE ON public.security_events
FOR EACH ROW
EXECUTE FUNCTION private.prevent_audit_record_mutation();


DROP TRIGGER IF EXISTS administrative_activity_immutable
    ON public.administrative_activity_logs;

CREATE TRIGGER administrative_activity_immutable
BEFORE UPDATE OR DELETE ON public.administrative_activity_logs
FOR EACH ROW
EXECUTE FUNCTION private.prevent_audit_record_mutation();


-- ============================================================
-- 6. CONTROLLED AUDIT APPEND FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.append_audit_log(
    p_event_category TEXT,
    p_action TEXT,
    p_actor_type TEXT,
    p_actor_user_id UUID DEFAULT NULL,
    p_actor_reference TEXT DEFAULT NULL,
    p_actor_role_snapshot TEXT DEFAULT NULL,
    p_actor_scope_snapshot JSONB DEFAULT '{}'::JSONB,
    p_target_type TEXT DEFAULT NULL,
    p_target_id TEXT DEFAULT NULL,
    p_related_entity_type TEXT DEFAULT NULL,
    p_related_entity_id TEXT DEFAULT NULL,
    p_result TEXT DEFAULT 'success',
    p_request_id TEXT DEFAULT NULL,
    p_correlation_id TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL,
    p_action_description TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_occurred_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF NOT private.audit_payload_is_safe(
        COALESCE(p_actor_scope_snapshot, '{}'::JSONB)
    ) OR NOT private.audit_payload_is_safe(
        COALESCE(p_metadata, '{}'::JSONB)
    ) THEN
        RAISE EXCEPTION
            'Audit payload contains a prohibited sensitive field.';
    END IF;

    INSERT INTO public.audit_logs (
        event_category,
        action,
        action_description,
        actor_type,
        actor_user_id,
        actor_reference,
        actor_role_snapshot,
        actor_scope_snapshot,
        target_type,
        target_id,
        related_entity_type,
        related_entity_id,
        result,
        request_id,
        correlation_id,
        idempotency_key,
        metadata,
        occurred_at
    )
    VALUES (
        p_event_category,
        p_action,
        p_action_description,
        p_actor_type,
        p_actor_user_id,
        p_actor_reference,
        p_actor_role_snapshot,
        COALESCE(p_actor_scope_snapshot, '{}'::JSONB),
        p_target_type,
        p_target_id,
        p_related_entity_type,
        p_related_entity_id,
        p_result,
        p_request_id,
        p_correlation_id,
        p_idempotency_key,
        COALESCE(p_metadata, '{}'::JSONB),
        COALESCE(p_occurred_at, NOW())
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;


-- ============================================================
-- 7. CONTROLLED SECURITY EVENT FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.record_security_event(
    p_event_type TEXT,
    p_severity TEXT,
    p_actor_user_id UUID DEFAULT NULL,
    p_affected_user_id UUID DEFAULT NULL,
    p_source_type TEXT DEFAULT NULL,
    p_source_reference TEXT DEFAULT NULL,
    p_country_code CHAR(2) DEFAULT NULL,
    p_region_reference TEXT DEFAULT NULL,
    p_risk_score SMALLINT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_request_id TEXT DEFAULT NULL,
    p_correlation_id TEXT DEFAULT NULL,
    p_occurred_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_audit_id UUID;
    v_security_id UUID;
BEGIN
    IF NOT private.audit_payload_is_safe(
        COALESCE(p_metadata, '{}'::JSONB)
    ) THEN
        RAISE EXCEPTION
            'Security event contains a prohibited sensitive field.';
    END IF;

    v_audit_id := public.append_audit_log(
        p_event_category := 'security',
        p_action := p_event_type,
        p_actor_type := CASE
            WHEN p_actor_user_id IS NULL THEN 'anonymous'
            ELSE 'customer'
        END,
        p_actor_user_id := p_actor_user_id,
        p_target_type := 'user',
        p_target_id := p_affected_user_id::TEXT,
        p_result := 'success',
        p_request_id := p_request_id,
        p_correlation_id := p_correlation_id,
        p_metadata := COALESCE(p_metadata, '{}'::JSONB),
        p_occurred_at := p_occurred_at
    );

    INSERT INTO public.security_events (
        audit_log_id,
        event_type,
        severity,
        actor_user_id,
        affected_user_id,
        source_type,
        source_reference,
        country_code,
        region_reference,
        risk_score,
        metadata,
        occurred_at
    )
    VALUES (
        v_audit_id,
        p_event_type,
        p_severity,
        p_actor_user_id,
        p_affected_user_id,
        p_source_type,
        p_source_reference,
        p_country_code,
        p_region_reference,
        p_risk_score,
        COALESCE(p_metadata, '{}'::JSONB),
        COALESCE(p_occurred_at, NOW())
    )
    RETURNING id INTO v_security_id;

    RETURN v_security_id;
END;
$$;


-- ============================================================
-- 8. CONTROLLED ADMINISTRATIVE ACTIVITY FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION public.record_admin_activity(
    p_admin_user_id UUID,
    p_admin_role_snapshot TEXT,
    p_admin_scope_snapshot JSONB,
    p_activity_type TEXT,
    p_module_name TEXT,
    p_target_type TEXT DEFAULT NULL,
    p_target_id TEXT DEFAULT NULL,
    p_approval_required BOOLEAN DEFAULT FALSE,
    p_approval_reference TEXT DEFAULT NULL,
    p_change_summary TEXT DEFAULT NULL,
    p_before_snapshot JSONB DEFAULT NULL,
    p_after_snapshot JSONB DEFAULT NULL,
    p_request_id TEXT DEFAULT NULL,
    p_correlation_id TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_occurred_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_audit_id UUID;
    v_admin_activity_id UUID;
    v_payload JSONB;
BEGIN
    v_payload := jsonb_build_object(
        'scope', COALESCE(p_admin_scope_snapshot, '{}'::JSONB),
        'before', p_before_snapshot,
        'after', p_after_snapshot,
        'metadata', COALESCE(p_metadata, '{}'::JSONB)
    );

    IF NOT private.audit_payload_is_safe(v_payload) THEN
        RAISE EXCEPTION
            'Administrative audit payload contains a prohibited sensitive field.';
    END IF;

    IF p_admin_user_id IS NULL THEN
        RAISE EXCEPTION
            'An administrative activity must identify its administrator.';
    END IF;

    IF p_admin_role_snapshot IS NULL
       OR length(trim(p_admin_role_snapshot)) = 0 THEN
        RAISE EXCEPTION
            'An administrative role snapshot is required.';
    END IF;

    v_audit_id := public.append_audit_log(
        p_event_category := 'administration',
        p_action := p_activity_type,
        p_actor_type := 'admin',
        p_actor_user_id := p_admin_user_id,
        p_actor_role_snapshot := p_admin_role_snapshot,
        p_actor_scope_snapshot := COALESCE(
            p_admin_scope_snapshot,
            '{}'::JSONB
        ),
        p_target_type := p_target_type,
        p_target_id := p_target_id,
        p_result := 'success',
        p_request_id := p_request_id,
        p_correlation_id := p_correlation_id,
        p_action_description := p_change_summary,
        p_metadata := COALESCE(p_metadata, '{}'::JSONB),
        p_occurred_at := p_occurred_at
    );

    INSERT INTO public.administrative_activity_logs (
        audit_log_id,
        admin_user_id,
        admin_role_snapshot,
        admin_scope_snapshot,
        activity_type,
        module_name,
        target_type,
        target_id,
        approval_required,
        approval_reference,
        change_summary,
        before_snapshot,
        after_snapshot,
        request_id,
        correlation_id,
        metadata,
        occurred_at
    )
    VALUES (
        v_audit_id,
        p_admin_user_id,
        p_admin_role_snapshot,
        COALESCE(p_admin_scope_snapshot, '{}'::JSONB),
        p_activity_type,
        p_module_name,
        p_target_type,
        p_target_id,
        COALESCE(p_approval_required, FALSE),
        p_approval_reference,
        p_change_summary,
        p_before_snapshot,
        p_after_snapshot,
        p_request_id,
        p_correlation_id,
        COALESCE(p_metadata, '{}'::JSONB),
        COALESCE(p_occurred_at, NOW())
    )
    RETURNING id INTO v_admin_activity_id;

    RETURN v_admin_activity_id;
END;
$$;


-- ============================================================
-- 9. ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.administrative_activity_logs ENABLE ROW LEVEL SECURITY;


-- No direct customer or anonymous access.
-- Privileged access is performed through controlled server-side
-- functions and authorised administrative Edge Functions.


-- ============================================================
-- 10. TABLE PRIVILEGES
-- ============================================================

REVOKE ALL ON TABLE public.audit_logs
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.security_events
    FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.administrative_activity_logs
    FROM PUBLIC, anon, authenticated;


GRANT SELECT ON TABLE public.audit_logs
    TO service_role;

GRANT SELECT ON TABLE public.security_events
    TO service_role;

GRANT SELECT ON TABLE public.administrative_activity_logs
    TO service_role;


-- Prevent direct writes that bypass the controlled functions.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
    ON TABLE public.audit_logs
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
    ON TABLE public.security_events
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
    ON TABLE public.administrative_activity_logs
    FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 11. FUNCTION EXECUTION PRIVILEGES
-- ============================================================

REVOKE ALL ON FUNCTION public.append_audit_log(
    TEXT, TEXT, TEXT, UUID, TEXT, TEXT, JSONB,
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
    TEXT, TEXT, JSONB, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.record_security_event(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, CHAR(2),
    TEXT, SMALLINT, JSONB, TEXT, TEXT, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.record_admin_activity(
    UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT,
    BOOLEAN, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT,
    JSONB, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION public.append_audit_log(
    TEXT, TEXT, TEXT, UUID, TEXT, TEXT, JSONB,
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
    TEXT, TEXT, JSONB, TIMESTAMPTZ
) TO service_role;

GRANT EXECUTE ON FUNCTION public.record_security_event(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, CHAR(2),
    TEXT, SMALLINT, JSONB, TEXT, TEXT, TIMESTAMPTZ
) TO service_role;

GRANT EXECUTE ON FUNCTION public.record_admin_activity(
    UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT,
    BOOLEAN, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT,
    JSONB, TIMESTAMPTZ
) TO service_role;


-- Internal safety function: callable only by its owner.
REVOKE ALL ON FUNCTION private.audit_payload_is_safe(JSONB)
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION private.prevent_audit_record_mutation()
    FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 12. DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.audit_logs IS
'Central append-only record of significant Rewario platform actions. Never store credentials, secrets, PINs, tokens or private message contents.';

COMMENT ON TABLE public.security_events IS
'Append-only security event records linked to the central audit log. Investigation status changes should be recorded as new audit events rather than modifying historical events.';

COMMENT ON TABLE public.administrative_activity_logs IS
'Append-only record of privileged administrative activity, including role snapshots, scope snapshots and sanitised change snapshots.';

COMMENT ON FUNCTION public.append_audit_log(
    TEXT, TEXT, TEXT, UUID, TEXT, TEXT, JSONB,
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
    TEXT, TEXT, JSONB, TIMESTAMPTZ
) IS
'Controlled server-side function for appending a sanitised platform audit event.';

COMMENT ON FUNCTION public.record_security_event(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, CHAR(2),
    TEXT, SMALLINT, JSONB, TEXT, TEXT, TIMESTAMPTZ
) IS
'Records a security event and its corresponding central audit event.';

COMMENT ON FUNCTION public.record_admin_activity(
    UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT,
    BOOLEAN, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT,
    JSONB, TIMESTAMPTZ
) IS
'Records an administrative operation and its sanitised before-and-after snapshots.';


-- ============================================================
-- END OF MIGRATION 022
-- ============================================================
