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


CREATE INDEX IF NOT EXISTS idx_security_events_source_reference
  ON public.security_events (source_reference, occurred_at DESC)
  WHERE source_reference IS NOT NULL;

-- Preserve the real privileged actor class in the linked audit record.
-- The previous implementation classified every authenticated event as a
-- customer, which obscured administrator and Super Admin activity.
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
    v_actor_type TEXT := 'anonymous';
    v_actor_role TEXT := NULL;
    v_actor_scope JSONB := '{}'::JSONB;
BEGIN
    IF NOT private.audit_payload_is_safe(COALESCE(p_metadata, '{}'::JSONB)) THEN
        RAISE EXCEPTION 'Security event contains a prohibited sensitive field.';
    END IF;

    IF p_actor_user_id IS NOT NULL THEN
      SELECT ur.role_key, jsonb_build_object('scope_type', ur.scope_type, 'scope_id', ur.scope_id)
        INTO v_actor_role, v_actor_scope
      FROM public.user_roles ur
      WHERE ur.user_id = p_actor_user_id
        AND (ur.role_key = 'super_admin' OR ur.role_key LIKE '%admin%' OR ur.role_key LIKE '%staff%')
      ORDER BY CASE WHEN ur.scope_type = 'global' AND ur.scope_id = '*' THEN 0 ELSE 1 END,
        CASE ur.role_key
          WHEN 'super_admin' THEN 1
          WHEN 'admin' THEN 2
          WHEN 'staff' THEN 3
          ELSE 4
        END
      LIMIT 1;

      v_actor_type := CASE
        WHEN v_actor_role = 'super_admin' THEN 'super_admin'
        WHEN v_actor_role LIKE '%admin%' THEN 'admin'
        WHEN v_actor_role LIKE '%staff%' THEN 'staff'
        ELSE 'customer'
      END;
    END IF;

    v_audit_id := public.append_audit_log(
        p_event_category := 'security',
        p_action := p_event_type,
        p_actor_type := v_actor_type,
        p_actor_user_id := p_actor_user_id,
        p_actor_role_snapshot := v_actor_role,
        p_actor_scope_snapshot := v_actor_scope,
        p_action_description := 'Security telemetry event: ' || p_event_type,
        p_target_type := CASE WHEN p_affected_user_id IS NULL THEN NULL ELSE 'user' END,
        p_target_id := p_affected_user_id::TEXT,
        p_result := CASE
          WHEN p_event_type IN ('login_failure','mfa_failure','permission_denied','privilege_escalation_attempt','unauthorised_access_attempt','rate_limit_exceeded','webhook_signature_failure','invalid_access_token','fraud_signal') THEN 'denied'
          ELSE 'success'
        END,
        p_request_id := p_request_id,
        p_correlation_id := p_correlation_id,
        p_metadata := COALESCE(p_metadata, '{}'::JSONB),
        p_occurred_at := p_occurred_at
    );

    INSERT INTO public.security_events (
        audit_log_id,event_type,severity,actor_user_id,affected_user_id,
        source_type,source_reference,country_code,region_reference,risk_score,
        metadata,occurred_at
    )
    VALUES (
        v_audit_id,p_event_type,p_severity,p_actor_user_id,p_affected_user_id,
        p_source_type,p_source_reference,p_country_code,p_region_reference,p_risk_score,
        COALESCE(p_metadata, '{}'::JSONB),COALESCE(p_occurred_at,NOW())
    )
    RETURNING id INTO v_security_id;

    RETURN v_security_id;
END;
$$;


-- Authorization and role changes are high-risk security events. The trigger
-- records the affected account and the assigning actor where the database row
-- carries a trusted assigned_by/granted_by/revoked_by value.
CREATE OR REPLACE FUNCTION private.audit_authorization_configuration_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $
DECLARE
  v_row JSONB;
  v_old_row JSONB := '{}'::JSONB;
  v_actor UUID;
  v_target UUID;
  v_role_key TEXT;
  v_old_role_key TEXT;
  v_permission_key TEXT;
  v_scope_type TEXT;
  v_scope_id TEXT;
  v_assigned_by TEXT;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_old_row := CASE WHEN TG_OP = 'INSERT' THEN '{}'::JSONB ELSE to_jsonb(OLD) END;
  v_actor := COALESCE(
    auth.uid(),
    NULLIF(v_row->>'actor_user_id','')::UUID,
    NULLIF(v_row->>'assigned_by','')::UUID,
    NULLIF(v_row->>'granted_by','')::UUID,
    NULLIF(v_row->>'revoked_by','')::UUID,
    NULLIF(v_old_row->>'actor_user_id','')::UUID,
    NULLIF(v_old_row->>'assigned_by','')::UUID,
    NULLIF(v_old_row->>'granted_by','')::UUID,
    NULLIF(v_old_row->>'revoked_by','')::UUID
  );
  v_target := COALESCE(NULLIF(v_row->>'user_id',''), NULLIF(v_old_row->>'user_id',''))::UUID;
  v_role_key := COALESCE(NULLIF(v_row->>'role_key',''), NULLIF(v_old_row->>'role_key',''));
  v_old_role_key := NULLIF(v_old_row->>'role_key','');
  v_permission_key := COALESCE(NULLIF(v_row->>'permission_key',''), NULLIF(v_old_row->>'permission_key',''));
  v_scope_type := COALESCE(NULLIF(v_row->>'scope_type',''), NULLIF(v_old_row->>'scope_type',''));
  v_scope_id := COALESCE(NULLIF(v_row->>'scope_id',''), NULLIF(v_old_row->>'scope_id',''));
  v_assigned_by := COALESCE(v_row->>'assigned_by', v_row->>'granted_by', v_row->>'revoked_by',
    v_old_row->>'assigned_by', v_old_row->>'granted_by', v_old_row->>'revoked_by');

  -- Ordinary customer-role creation is expected application activity, not
  -- a privileged authorization change. Alert only on privileged role changes.
  IF TG_TABLE_NAME = 'user_roles'
     AND NOT (
       v_role_key = 'super_admin' OR v_role_key LIKE '%admin%' OR v_role_key LIKE '%staff%'
       OR v_old_role_key = 'super_admin' OR v_old_role_key LIKE '%admin%' OR v_old_role_key LIKE '%staff%'
     )
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'app_roles'
     AND NOT (v_role_key = 'super_admin' OR v_role_key LIKE '%admin%' OR v_role_key LIKE '%staff%')
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'role_permissions'
     AND NOT (
       v_role_key = 'super_admin' OR v_role_key LIKE '%admin%' OR v_role_key LIKE '%staff%'
       OR v_permission_key LIKE 'manage_%'
       OR v_permission_key LIKE '%admin%'
       OR v_permission_key LIKE '%security%'
       OR v_permission_key LIKE '%payment%'
       OR v_permission_key LIKE '%role%'
       OR v_permission_key LIKE '%permission%'
     )
  THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  PERFORM public.record_security_event(
    p_event_type := 'security_configuration_changed',
    p_severity := 'critical',
    p_actor_user_id := v_actor,
    p_affected_user_id := v_target,
    p_source_type := 'database_trigger',
    p_source_reference := NULL,
    p_country_code := NULL,
    p_region_reference := NULL,
    p_risk_score := 100,
    p_metadata := jsonb_build_object(
      'table_name', TG_TABLE_NAME,
      'operation', TG_OP,
      'role_key', v_role_key,
      'previous_role_key', v_old_role_key,
      'permission_key', v_permission_key,
      'scope_type', v_scope_type,
      'scope_id', v_scope_id,
      'assignment_actor_reference', v_assigned_by,
      'actor_user_reference', v_row->>'actor_user_id',
      'provider_id', v_row->>'provider_id',
      'provider_config_id', v_row->>'provider_config_id',
      'previous_primary_config_id', v_row->>'previous_primary_config_id',
      'country_id', v_row->>'country_id',
      'provider_code', v_row->>'provider_code',
      'config_id', v_row->>'id',
      'payment_method', v_row->>'payment_method',
      'currency_code', v_row->>'currency_code',
      'environment', v_row->>'environment',
      'notification_channel', v_row->>'channel',
      'is_enabled', v_row->>'is_enabled',
      'is_active', v_row->>'is_active',
      'is_primary', v_row->>'is_primary',
      'maintenance_mode', v_row->>'maintenance_mode',
      'provider_reference_configured', (v_row ? 'credential_secret_name') OR (v_row ? 'secret_reference'),
      'action_code', v_row->>'action_code',
      'request_reference', v_row->>'request_id',
      'actor_attribution', CASE WHEN v_actor IS NULL THEN 'not_available' ELSE 'database_claim_or_assignment_field' END
    ),
    p_request_id := NULL,
    p_correlation_id := NULL,
    p_occurred_at := NOW()
  );

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$;

DROP TRIGGER IF EXISTS security_audit_user_roles ON public.user_roles;
CREATE TRIGGER security_audit_user_roles
AFTER INSERT OR UPDATE OR DELETE ON public.user_roles
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_user_permissions ON public.user_permissions;
CREATE TRIGGER security_audit_user_permissions
AFTER INSERT OR UPDATE OR DELETE ON public.user_permissions
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_role_permissions ON public.role_permissions;
CREATE TRIGGER security_audit_role_permissions
AFTER INSERT OR UPDATE OR DELETE ON public.role_permissions
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_regional_admin_assignments ON public.regional_admin_assignments;
CREATE TRIGGER security_audit_regional_admin_assignments
AFTER INSERT OR UPDATE OR DELETE ON public.regional_admin_assignments
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_app_roles ON public.app_roles;
CREATE TRIGGER security_audit_app_roles
AFTER INSERT OR UPDATE OR DELETE ON public.app_roles
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_permissions ON public.permissions;
CREATE TRIGGER security_audit_permissions
AFTER INSERT OR UPDATE OR DELETE ON public.permissions
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_payment_provider_configs ON public.payment_provider_configs;
CREATE TRIGGER security_audit_payment_provider_configs
AFTER INSERT OR UPDATE OR DELETE ON public.payment_provider_configs
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_payment_providers ON public.payment_providers;
CREATE TRIGGER security_audit_payment_providers
AFTER INSERT OR UPDATE OR DELETE ON public.payment_providers
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_payment_provider_routing ON public.payment_provider_routing_audit;
CREATE TRIGGER security_audit_payment_provider_routing
AFTER INSERT ON public.payment_provider_routing_audit
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

DROP TRIGGER IF EXISTS security_audit_notification_provider_configs ON public.notification_provider_configs;
CREATE TRIGGER security_audit_notification_provider_configs
AFTER INSERT OR UPDATE OR DELETE ON public.notification_provider_configs
FOR EACH ROW EXECUTE FUNCTION private.audit_authorization_configuration_changes();

REVOKE ALL ON FUNCTION private.audit_authorization_configuration_changes() FROM PUBLIC, anon, authenticated, service_role;


-- A valid provider webhook is not sufficient by itself: the payment must
-- also have a completed checkout session initialized by Rewario's server.
-- This blocks fulfilment for direct/off-platform gateway charges that reuse
-- a pending Rewario reference without the platform's checkout initialization.
CREATE OR REPLACE FUNCTION public.is_payment_checkout_initialized(
  p_payment_id UUID,
  p_provider_code TEXT,
  p_provider_reference TEXT
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $
  SELECT EXISTS (
    SELECT 1
    FROM private.payment_checkout_initializations s
    WHERE s.payment_id = p_payment_id
      AND s.provider_code = p_provider_code
      AND s.provider_reference = p_provider_reference
      AND s.initialization_status = 'ready'
      AND s.checkout_url IS NOT NULL
  );
$;

REVOKE ALL ON FUNCTION public.is_payment_checkout_initialized(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_payment_checkout_initialized(UUID, TEXT, TEXT)
  TO service_role;


-- Corporate campaign settings can contain private company-brand asset paths
-- and immutable snapshots. Members may read safe campaign columns, but never
-- the private campaign_settings JSON directly.
REVOKE SELECT ON TABLE public.corporate_gifting_campaigns FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.corporate_gifting_campaigns TO service_role;
GRANT SELECT (
  id,corporate_account_id,campaign_reference,campaign_name,campaign_description,
  campaign_type,gifting_service,department_id,brand_profile_id,billing_profile_id,
  currency_code,planned_recipient_count,campaign_status,scheduled_at,starts_at,
  ends_at,created_by,submitted_at,approved_at,completed_at,created_at,updated_at
) ON TABLE public.corporate_gifting_campaigns TO authenticated;

COMMENT ON TABLE public.security_event_reviews IS
'Append-only Super Admin investigation notes and dispositions for immutable security events.';
COMMENT ON TABLE public.security_alert_outbox IS
'Durable in-app security alert queue for the global Super Admin. External email/SMS delivery is a separate configured channel.';
