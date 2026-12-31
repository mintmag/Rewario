
-- ============================================================
-- REWARIO
-- STAGE 9.8.19
-- NOTIFICATION ENGINE AND MULTI-CHANNEL COMMUNICATION
-- Migration: 019_notifications.sql
-- ============================================================

-- ------------------------------------------------------------
-- 1. NOTIFICATION PROVIDERS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    provider_code TEXT NOT NULL UNIQUE,
    provider_name TEXT NOT NULL,

    provider_type TEXT NOT NULL CHECK (
        provider_type IN (
            'whatsapp',
            'sms',
            'email',
            'push',
            'voice',
            'multi_channel'
        )
    ),

    supported_channels TEXT[] NOT NULL DEFAULT '{}',

    website_url TEXT,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    is_test_mode BOOLEAN NOT NULL DEFAULT TRUE,

    priority INTEGER NOT NULL DEFAULT 100,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_providers_active
ON public.notification_providers (
    provider_type,
    is_active,
    priority
);


-- ------------------------------------------------------------
-- 2. PROVIDER CONFIGURATIONS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_provider_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    provider_id UUID NOT NULL
        REFERENCES public.notification_providers(id)
        ON DELETE RESTRICT,

    country_code CHAR(2),

    currency_code CHAR(3),

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email',
            'push',
            'automated_voice_call'
        )
    ),

    environment TEXT NOT NULL DEFAULT 'test'
        CHECK (environment IN ('test', 'production')),

    secret_reference TEXT,

    sender_identifier TEXT,

    sender_name TEXT,

    configuration JSONB NOT NULL DEFAULT '{}'::JSONB,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,

    is_primary BOOLEAN NOT NULL DEFAULT FALSE,

    priority INTEGER NOT NULL DEFAULT 100,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_provider_config_country_check
    CHECK (
        country_code IS NULL
        OR country_code ~ '^[A-Z]{2}$'
    ),

    CONSTRAINT notification_provider_config_currency_check
    CHECK (
        currency_code IS NULL
        OR currency_code ~ '^[A-Z]{3}$'
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_provider_configs_lookup
ON public.notification_provider_configs (
    country_code,
    channel,
    is_active,
    priority
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_notification_provider_configs_primary
ON public.notification_provider_configs (
    provider_id,
    country_code,
    channel,
    environment
)
WHERE is_primary = TRUE;


-- ------------------------------------------------------------
-- 3. NOTIFICATION TEMPLATES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    template_code TEXT NOT NULL UNIQUE,

    template_name TEXT NOT NULL,

    description TEXT,

    category TEXT NOT NULL CHECK (
        category IN (
            'gift',
            'surprise',
            'gift_circle',
            'marketplace',
            'partner_service',
            'payment',
            'delivery',
            'support',
            'security',
            'account',
            'rewards',
            'marketing',
            'system',
            'other'
        )
    ),

    purpose TEXT NOT NULL CHECK (
        purpose IN (
            'transactional',
            'service',
            'security',
            'marketing',
            'operational'
        )
    ),

    supported_channels TEXT[] NOT NULL DEFAULT '{}',

    required_variables TEXT[] NOT NULL DEFAULT '{}',

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_templates_category
ON public.notification_templates (
    category,
    purpose,
    is_active
);


-- ------------------------------------------------------------
-- 4. NOTIFICATION TEMPLATE VERSIONS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_template_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    template_id UUID NOT NULL
        REFERENCES public.notification_templates(id)
        ON DELETE RESTRICT,

    version_number INTEGER NOT NULL,

    language_code TEXT NOT NULL DEFAULT 'en',

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email',
            'push',
            'in_app',
            'automated_voice_call'
        )
    ),

    subject_template TEXT,

    body_template TEXT NOT NULL,

    provider_template_name TEXT,

    provider_template_id TEXT,

    template_variables JSONB NOT NULL DEFAULT '{}'::JSONB,

    approval_status TEXT NOT NULL DEFAULT 'draft'
        CHECK (
            approval_status IN (
                'draft',
                'pending_approval',
                'approved',
                'rejected',
                'archived'
            )
        ),

    is_current BOOLEAN NOT NULL DEFAULT FALSE,

    approved_by UUID REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    approved_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_template_version_unique
    UNIQUE (
        template_id,
        version_number,
        language_code,
        channel
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_notification_template_current_version
ON public.notification_template_versions (
    template_id,
    language_code,
    channel
)
WHERE is_current = TRUE;

CREATE INDEX IF NOT EXISTS idx_notification_template_versions_lookup
ON public.notification_template_versions (
    template_id,
    language_code,
    channel,
    approval_status
);


-- ------------------------------------------------------------
-- 5. USER NOTIFICATION PREFERENCES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email',
            'push',
            'in_app',
            'automated_voice_call'
        )
    ),

    purpose TEXT NOT NULL CHECK (
        purpose IN (
            'transactional',
            'service',
            'security',
            'marketing',
            'operational'
        )
    ),

    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,

    quiet_hours_start TIME,

    quiet_hours_end TIME,

    timezone TEXT,

    preferred_language TEXT NOT NULL DEFAULT 'en',

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_preference_unique
    UNIQUE (user_id, channel, purpose),

    CONSTRAINT notification_quiet_hours_check
    CHECK (
        quiet_hours_enabled = FALSE
        OR (
            quiet_hours_start IS NOT NULL
            AND quiet_hours_end IS NOT NULL
            AND quiet_hours_start <> quiet_hours_end
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_preferences_user
ON public.notification_preferences (
    user_id,
    channel,
    purpose
);


-- ------------------------------------------------------------
-- 6. NOTIFICATION CONSENT RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    contact_type TEXT NOT NULL CHECK (
        contact_type IN (
            'phone',
            'email',
            'whatsapp'
        )
    ),

    contact_value TEXT NOT NULL,

    country_code CHAR(2),

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email',
            'automated_voice_call'
        )
    ),

    purpose TEXT NOT NULL CHECK (
        purpose IN (
            'transactional',
            'service',
            'security',
            'marketing',
            'operational'
        )
    ),

    consent_status TEXT NOT NULL CHECK (
        consent_status IN (
            'granted',
            'withdrawn',
            'denied',
            'pending',
            'expired'
        )
    ),

    lawful_basis TEXT,

    consent_source TEXT,

    consent_text_version TEXT,

    consent_evidence JSONB NOT NULL DEFAULT '{}'::JSONB,

    granted_at TIMESTAMPTZ,

    withdrawn_at TIMESTAMPTZ,

    expires_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_consents_contact
ON public.notification_consents (
    contact_type,
    contact_value,
    channel,
    purpose
);

CREATE INDEX IF NOT EXISTS idx_notification_consents_user
ON public.notification_consents (
    user_id,
    consent_status
);


-- ------------------------------------------------------------
-- 7. NOTIFICATION JOBS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    job_reference TEXT NOT NULL UNIQUE,

    recipient_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    recipient_name TEXT,

    recipient_contact TEXT NOT NULL,

    contact_type TEXT NOT NULL CHECK (
        contact_type IN (
            'phone',
            'email',
            'whatsapp',
            'device_token'
        )
    ),

    country_code CHAR(2),

    timezone TEXT,

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email',
            'push',
            'in_app',
            'automated_voice_call'
        )
    ),

    purpose TEXT NOT NULL CHECK (
        purpose IN (
            'transactional',
            'service',
            'security',
            'marketing',
            'operational'
        )
    ),

    category TEXT NOT NULL,

    template_version_id UUID
        REFERENCES public.notification_template_versions(id)
        ON DELETE RESTRICT,

    subject TEXT,

    rendered_content TEXT,

    content_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    related_entity_type TEXT,

    related_entity_id UUID,

    digital_gift_id UUID
        REFERENCES public.digital_gifts(id)
        ON DELETE SET NULL,

    surprise_order_id UUID
        REFERENCES public.surprise_orders(id)
        ON DELETE SET NULL,

    partner_service_order_id UUID
        REFERENCES public.partner_service_orders(id)
        ON DELETE SET NULL,

    support_ticket_id UUID
        REFERENCES public.support_tickets(id)
        ON DELETE SET NULL,

    priority INTEGER NOT NULL DEFAULT 100,

    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (
            status IN (
                'queued',
                'scheduled',
                'processing',
                'sent',
                'delivered',
                'read',
                'replied',
                'acknowledged',
                'failed',
                'cancelled',
                'expired'
            )
        ),

    scheduled_at TIMESTAMPTZ,

    next_attempt_at TIMESTAMPTZ,

    expires_at TIMESTAMPTZ,

    max_attempts INTEGER NOT NULL DEFAULT 3
        CHECK (max_attempts BETWEEN 1 AND 20),

    attempt_count INTEGER NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0),

    idempotency_key TEXT NOT NULL UNIQUE,

    escalation_group_id UUID,

    requires_acknowledgement BOOLEAN NOT NULL DEFAULT FALSE,

    acknowledged_at TIMESTAMPTZ,

    last_error_code TEXT,

    last_error_message TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_job_attempt_count_check
    CHECK (attempt_count <= max_attempts),

    CONSTRAINT notification_job_expiry_check
    CHECK (
        expires_at IS NULL
        OR scheduled_at IS NULL
        OR expires_at > scheduled_at
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_queue
ON public.notification_jobs (
    status,
    next_attempt_at,
    priority
);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_recipient
ON public.notification_jobs (
    recipient_user_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_escalation
ON public.notification_jobs (
    escalation_group_id,
    status
);

CREATE INDEX IF NOT EXISTS idx_notification_jobs_related_entity
ON public.notification_jobs (
    related_entity_type,
    related_entity_id
);


-- ------------------------------------------------------------
-- 8. NOTIFICATION ATTEMPTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    notification_job_id UUID NOT NULL
        REFERENCES public.notification_jobs(id)
        ON DELETE RESTRICT,

    attempt_number INTEGER NOT NULL,

    provider_id UUID
        REFERENCES public.notification_providers(id)
        ON DELETE SET NULL,

    provider_config_id UUID
        REFERENCES public.notification_provider_configs(id)
        ON DELETE SET NULL,

    provider_message_id TEXT,

    status TEXT NOT NULL DEFAULT 'started'
        CHECK (
            status IN (
                'started',
                'accepted',
                'sent',
                'delivered',
                'read',
                'failed',
                'undelivered',
                'unknown'
            )
        ),

    request_reference TEXT,

    response_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    error_code TEXT,

    error_message TEXT,

    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_attempt_number_unique
    UNIQUE (
        notification_job_id,
        attempt_number
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_attempts_job
ON public.notification_attempts (
    notification_job_id,
    attempt_number DESC
);

CREATE INDEX IF NOT EXISTS idx_notification_attempts_provider_message
ON public.notification_attempts (
    provider_id,
    provider_message_id
);


-- ------------------------------------------------------------
-- 9. NOTIFICATION DELIVERY EVENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_delivery_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    notification_job_id UUID NOT NULL
        REFERENCES public.notification_jobs(id)
        ON DELETE RESTRICT,

    notification_attempt_id UUID
        REFERENCES public.notification_attempts(id)
        ON DELETE SET NULL,

    provider_id UUID
        REFERENCES public.notification_providers(id)
        ON DELETE SET NULL,

    provider_event_id TEXT,

    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'accepted',
            'sent',
            'delivered',
            'read',
            'failed',
            'undelivered',
            'replied',
            'acknowledged',
            'expired',
            'cancelled',
            'unknown'
        )
    ),

    event_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    provider_payload JSONB NOT NULL DEFAULT '{}'::JSONB,

    processed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_notification_delivery_provider_event
ON public.notification_delivery_events (
    provider_id,
    provider_event_id
)
WHERE provider_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_delivery_job
ON public.notification_delivery_events (
    notification_job_id,
    event_timestamp DESC
);


-- ------------------------------------------------------------
-- 10. IN-APP NOTIFICATION INBOX
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_inbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    notification_job_id UUID
        REFERENCES public.notification_jobs(id)
        ON DELETE SET NULL,

    title TEXT NOT NULL,

    message TEXT NOT NULL,

    category TEXT NOT NULL,

    action_url TEXT,

    related_entity_type TEXT,

    related_entity_id UUID,

    is_read BOOLEAN NOT NULL DEFAULT FALSE,

    read_at TIMESTAMPTZ,

    is_archived BOOLEAN NOT NULL DEFAULT FALSE,

    archived_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_inbox_read_check
    CHECK (
        (is_read = FALSE AND read_at IS NULL)
        OR
        (is_read = TRUE AND read_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_inbox_user
ON public.notification_inbox (
    user_id,
    is_read,
    created_at DESC
);


-- ------------------------------------------------------------
-- 11. RECIPIENT ACKNOWLEDGEMENTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_acknowledgements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    notification_job_id UUID NOT NULL
        REFERENCES public.notification_jobs(id)
        ON DELETE RESTRICT,

    recipient_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    acknowledgement_type TEXT NOT NULL CHECK (
        acknowledgement_type IN (
            'button_confirmation',
            'inbound_reply',
            'secure_link_confirmation',
            'recipient_portal_confirmation',
            'manual_support_confirmation',
            'other'
        )
    ),

    acknowledgement_source TEXT,

    response_reference TEXT,

    acknowledgement_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_acknowledgements_job
ON public.notification_acknowledgements (
    notification_job_id,
    acknowledged_at DESC
);


-- ------------------------------------------------------------
-- 12. VOICE-CALL ESCALATION POLICIES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_voice_escalation_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    policy_name TEXT NOT NULL,

    country_code CHAR(2),

    category TEXT NOT NULL,

    is_active BOOLEAN NOT NULL DEFAULT FALSE,

    requires_consent BOOLEAN NOT NULL DEFAULT TRUE,

    allowed_purposes TEXT[] NOT NULL DEFAULT ARRAY[
        'transactional',
        'service'
    ],

    initial_wait_minutes INTEGER NOT NULL DEFAULT 1440
        CHECK (initial_wait_minutes >= 0),

    minimum_interval_minutes INTEGER NOT NULL DEFAULT 1440
        CHECK (minimum_interval_minutes >= 15),

    maximum_call_attempts INTEGER NOT NULL DEFAULT 2
        CHECK (maximum_call_attempts BETWEEN 0 AND 5),

    calling_hours_start TIME NOT NULL DEFAULT '09:00',

    calling_hours_end TIME NOT NULL DEFAULT '18:00',

    allowed_days SMALLINT[] NOT NULL DEFAULT ARRAY[
        1, 2, 3, 4, 5
    ],

    maximum_cost_minor BIGINT,

    currency_code CHAR(3),

    stop_on_reply BOOLEAN NOT NULL DEFAULT TRUE,

    stop_on_acknowledgement BOOLEAN NOT NULL DEFAULT TRUE,

    stop_on_gift_open BOOLEAN NOT NULL DEFAULT TRUE,

    stop_on_gift_redemption BOOLEAN NOT NULL DEFAULT TRUE,

    call_script_template_id UUID
        REFERENCES public.notification_templates(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_voice_policy_days_check
    CHECK (
        allowed_days <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]
    ),

    CONSTRAINT notification_voice_policy_hours_check
    CHECK (
        calling_hours_start <> calling_hours_end
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_voice_policies
ON public.notification_voice_escalation_policies (
    country_code,
    category,
    is_active
);


-- ------------------------------------------------------------
-- 13. VOICE-CALL ATTEMPTS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_voice_call_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    notification_job_id UUID NOT NULL
        REFERENCES public.notification_jobs(id)
        ON DELETE RESTRICT,

    escalation_policy_id UUID
        REFERENCES public.notification_voice_escalation_policies(id)
        ON DELETE SET NULL,

    provider_id UUID
        REFERENCES public.notification_providers(id)
        ON DELETE SET NULL,

    provider_call_id TEXT,

    recipient_phone TEXT NOT NULL,

    attempt_number INTEGER NOT NULL,

    consent_record_id UUID
        REFERENCES public.notification_consents(id)
        ON DELETE SET NULL,

    eligibility_checked_at TIMESTAMPTZ,

    eligibility_result TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            eligibility_result IN (
                'pending',
                'eligible',
                'blocked_no_consent',
                'blocked_opt_out',
                'blocked_quiet_hours',
                'blocked_regional_policy',
                'blocked_attempt_limit',
                'blocked_budget',
                'blocked_recipient_response',
                'blocked_other'
            )
        ),

    call_status TEXT NOT NULL DEFAULT 'queued'
        CHECK (
            call_status IN (
                'queued',
                'initiated',
                'ringing',
                'answered',
                'not_answered',
                'busy',
                'failed',
                'completed',
                'cancelled'
            )
        ),

    call_duration_seconds INTEGER,

    cost_minor BIGINT,

    currency_code CHAR(3),

    call_result TEXT,

    provider_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    scheduled_at TIMESTAMPTZ,

    initiated_at TIMESTAMPTZ,

    completed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_voice_attempt_unique
    UNIQUE (
        notification_job_id,
        attempt_number
    ),

    CONSTRAINT notification_voice_duration_check
    CHECK (
        call_duration_seconds IS NULL
        OR call_duration_seconds >= 0
    ),

    CONSTRAINT notification_voice_cost_check
    CHECK (
        cost_minor IS NULL
        OR cost_minor >= 0
    )
);

CREATE INDEX IF NOT EXISTS idx_notification_voice_attempts_job
ON public.notification_voice_call_attempts (
    notification_job_id,
    attempt_number
);

CREATE INDEX IF NOT EXISTS idx_notification_voice_provider_call
ON public.notification_voice_call_attempts (
    provider_id,
    provider_call_id
);


-- ------------------------------------------------------------
-- 14. INBOUND NOTIFICATION RESPONSES
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.notification_inbound_responses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    provider_id UUID
        REFERENCES public.notification_providers(id)
        ON DELETE SET NULL,

    provider_message_id TEXT,

    provider_event_id TEXT,

    sender_contact TEXT NOT NULL,

    contact_type TEXT NOT NULL CHECK (
        contact_type IN (
            'phone',
            'email',
            'whatsapp'
        )
    ),

    channel TEXT NOT NULL CHECK (
        channel IN (
            'whatsapp',
            'sms',
            'email'
        )
    ),

    recipient_user_id UUID
        REFERENCES public.profiles(id)
        ON DELETE SET NULL,

    notification_job_id UUID
        REFERENCES public.notification_jobs(id)
        ON DELETE SET NULL,

    response_type TEXT NOT NULL DEFAULT 'message'
        CHECK (
            response_type IN (
                'message',
                'acknowledgement',
                'opt_out',
                'opt_in',
                'help',
                'complaint',
                'unknown'
            )
        ),

    response_text TEXT,

    response_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    processed_at TIMESTAMPTZ,

    processing_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (
            processing_status IN (
                'pending',
                'processed',
                'ignored',
                'failed'
            )
        ),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS
idx_notification_inbound_provider_event
ON public.notification_inbound_responses (
    provider_id,
    provider_event_id
)
WHERE provider_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_inbound_sender
ON public.notification_inbound_responses (
    sender_contact,
    received_at DESC
);


-- ------------------------------------------------------------
-- 15. UPDATED_AT TRIGGERS
-- ------------------------------------------------------------

CREATE TRIGGER set_notification_providers_updated_at
BEFORE UPDATE ON public.notification_providers
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_provider_configs_updated_at
BEFORE UPDATE ON public.notification_provider_configs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_templates_updated_at
BEFORE UPDATE ON public.notification_templates
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_preferences_updated_at
BEFORE UPDATE ON public.notification_preferences
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_consents_updated_at
BEFORE UPDATE ON public.notification_consents
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_jobs_updated_at
BEFORE UPDATE ON public.notification_jobs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER set_notification_voice_policies_updated_at
BEFORE UPDATE ON public.notification_voice_escalation_policies
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ------------------------------------------------------------
-- 16. ROW LEVEL SECURITY
-- ------------------------------------------------------------

ALTER TABLE public.notification_providers
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_provider_configs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_templates
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_template_versions
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_preferences
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_consents
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_jobs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_attempts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_delivery_events
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_inbox
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_acknowledgements
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_voice_escalation_policies
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_voice_call_attempts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notification_inbound_responses
ENABLE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 17. REMOVE DEFAULT TABLE PRIVILEGES
-- ------------------------------------------------------------

REVOKE ALL ON public.notification_providers
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_provider_configs
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_templates
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_template_versions
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_preferences
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_consents
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_jobs
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_attempts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_delivery_events
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_inbox
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_acknowledgements
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_voice_escalation_policies
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_voice_call_attempts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.notification_inbound_responses
FROM PUBLIC, anon, authenticated;


-- ------------------------------------------------------------
-- 18. CUSTOMER ACCESS POLICIES
-- ------------------------------------------------------------

CREATE POLICY notification_preferences_select_own
ON public.notification_preferences
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));

CREATE POLICY notification_preferences_insert_own
ON public.notification_preferences
FOR INSERT
TO authenticated
WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY notification_preferences_update_own
ON public.notification_preferences
FOR UPDATE
TO authenticated
USING (user_id = (SELECT auth.uid()))
WITH CHECK (user_id = (SELECT auth.uid()));


CREATE POLICY notification_inbox_select_own
ON public.notification_inbox
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));

CREATE POLICY notification_inbox_update_own
ON public.notification_inbox
FOR UPDATE
TO authenticated
USING (user_id = (SELECT auth.uid()))
WITH CHECK (user_id = (SELECT auth.uid()));


CREATE POLICY notification_jobs_select_own
ON public.notification_jobs
FOR SELECT
TO authenticated
USING (
    recipient_user_id = (SELECT auth.uid())
);

CREATE POLICY notification_acknowledgements_select_own
ON public.notification_acknowledgements
FOR SELECT
TO authenticated
USING (
    recipient_user_id = (SELECT auth.uid())
);


-- ------------------------------------------------------------
-- 19. GRANTS
-- ------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE
ON public.notification_preferences
TO authenticated;

GRANT SELECT, UPDATE
ON public.notification_inbox
TO authenticated;

GRANT SELECT
ON public.notification_jobs
TO authenticated;

GRANT SELECT
ON public.notification_acknowledgements
TO authenticated;


-- ------------------------------------------------------------
-- 20. SERVICE ROLE ACCESS
-- ------------------------------------------------------------

GRANT ALL PRIVILEGES ON
    public.notification_providers,
    public.notification_provider_configs,
    public.notification_templates,
    public.notification_template_versions,
    public.notification_preferences,
    public.notification_consents,
    public.notification_jobs,
    public.notification_attempts,
    public.notification_delivery_events,
    public.notification_inbox,
    public.notification_acknowledgements,
    public.notification_voice_escalation_policies,
    public.notification_voice_call_attempts,
    public.notification_inbound_responses
TO service_role;


-- ------------------------------------------------------------
-- 21. TABLE COMMENTS
-- ------------------------------------------------------------

COMMENT ON TABLE public.notification_providers IS
'Registered external communication providers for Rewario notification channels.';

COMMENT ON TABLE public.notification_provider_configs IS
'Country-specific notification provider configurations. Credentials are stored outside the database; only secret references are stored here.';

COMMENT ON TABLE public.notification_templates IS
'Reusable notification templates for Rewario services and communication purposes.';

COMMENT ON TABLE public.notification_template_versions IS
'Versioned and localised notification templates with approval tracking.';

COMMENT ON TABLE public.notification_preferences IS
'Customer-controlled notification channel and communication-purpose preferences.';

COMMENT ON TABLE public.notification_consents IS
'Communication consent, lawful-basis records, withdrawals and opt-out history.';

COMMENT ON TABLE public.notification_jobs IS
'Central queue for WhatsApp, SMS, email, push, in-app and automated voice-call notifications.';

COMMENT ON TABLE public.notification_attempts IS
'Individual provider sending attempts for notification jobs.';

COMMENT ON TABLE public.notification_delivery_events IS
'Provider delivery, read, failure and response events. Delivery and read events do not imply gift acceptance.';

COMMENT ON TABLE public.notification_inbox IS
'Customer-facing in-app notification history.';

COMMENT ON TABLE public.notification_acknowledgements IS
'Explicit recipient acknowledgements, separate from provider delivery and read receipts.';

COMMENT ON TABLE public.notification_voice_escalation_policies IS
'Regional rules governing when automated notification calls may be attempted.';

COMMENT ON TABLE public.notification_voice_call_attempts IS
'Automated notification voice-call eligibility checks, provider calls, costs and outcomes. This is not personal recorded greeting media.';

COMMENT ON TABLE public.notification_inbound_responses IS
'Inbound WhatsApp, SMS and email responses, including opt-outs and recipient acknowledgements.';


-- ============================================================
-- END OF MIGRATION 019
-- ============================================================

