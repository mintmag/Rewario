-- Isolated notification consent and job schema for migration 037.

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;

CREATE SCHEMA auth;
CREATE TABLE auth.users (
    id UUID PRIMARY KEY
);

CREATE TABLE public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id)
);

CREATE TABLE public.digital_gifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sender_user_id UUID NOT NULL REFERENCES auth.users(id),
    gift_reference TEXT NOT NULL UNIQUE,
    recipient_name TEXT,
    recipient_email TEXT,
    recipient_whatsapp_phone TEXT,
    recipient_sms_phone TEXT,
    sender_display_mode TEXT NOT NULL DEFAULT 'named'
        CHECK (sender_display_mode IN ('named', 'anonymous', 'company')),
    sender_display_name TEXT,
    company_name TEXT,
    company_logo_url TEXT,
    status TEXT NOT NULL DEFAULT 'draft'
);

CREATE TABLE public.gift_credential_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    gift_id UUID NOT NULL UNIQUE REFERENCES public.digital_gifts(id) ON DELETE RESTRICT
);

CREATE TABLE public.notification_template_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid()
);

CREATE TABLE public.surprise_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid()
);

CREATE TABLE public.partner_service_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid()
);

CREATE TABLE public.support_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid()
);

CREATE TABLE public.notification_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    contact_type TEXT NOT NULL CHECK (contact_type IN ('phone', 'email', 'whatsapp')),
    contact_value TEXT NOT NULL,
    country_code CHAR(2),
    channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'email', 'automated_voice_call')),
    purpose TEXT NOT NULL CHECK (purpose IN ('transactional', 'service', 'security', 'marketing', 'operational')),
    consent_status TEXT NOT NULL CHECK (consent_status IN ('granted', 'withdrawn', 'denied', 'pending', 'expired')),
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

CREATE TABLE public.notification_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_reference TEXT NOT NULL UNIQUE,
    recipient_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    recipient_name TEXT,
    recipient_contact TEXT NOT NULL,
    contact_type TEXT NOT NULL CHECK (contact_type IN ('phone', 'email', 'whatsapp', 'device_token')),
    country_code CHAR(2),
    timezone TEXT,
    channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'email', 'push', 'in_app', 'automated_voice_call')),
    purpose TEXT NOT NULL CHECK (purpose IN ('transactional', 'service', 'security', 'marketing', 'operational')),
    category TEXT NOT NULL,
    template_version_id UUID REFERENCES public.notification_template_versions(id) ON DELETE RESTRICT,
    subject TEXT,
    rendered_content TEXT,
    content_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    related_entity_type TEXT,
    related_entity_id UUID,
    digital_gift_id UUID REFERENCES public.digital_gifts(id) ON DELETE SET NULL,
    surprise_order_id UUID REFERENCES public.surprise_orders(id) ON DELETE SET NULL,
    partner_service_order_id UUID REFERENCES public.partner_service_orders(id) ON DELETE SET NULL,
    support_ticket_id UUID REFERENCES public.support_tickets(id) ON DELETE SET NULL,
    priority INTEGER NOT NULL DEFAULT 100,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'scheduled', 'processing', 'sent', 'delivered', 'read', 'replied', 'acknowledged', 'failed', 'cancelled', 'expired')),
    scheduled_at TIMESTAMPTZ,
    next_attempt_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    idempotency_key TEXT NOT NULL UNIQUE,
    escalation_group_id UUID,
    requires_acknowledgement BOOLEAN NOT NULL DEFAULT FALSE,
    acknowledged_at TIMESTAMPTZ,
    last_error_code TEXT,
    last_error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT notification_job_attempt_count_check CHECK (attempt_count <= max_attempts),
    CONSTRAINT notification_job_expiry_check CHECK (expires_at IS NULL OR scheduled_at IS NULL OR expires_at > scheduled_at)
);

CREATE TABLE IF NOT EXISTS public.notification_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_job_id UUID NOT NULL REFERENCES public.notification_jobs(id),
    attempt_number INTEGER NOT NULL,
    provider_id UUID,
    provider_config_id UUID,
    provider_message_id TEXT,
    status TEXT NOT NULL DEFAULT 'started',
    response_metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
    error_code TEXT,
    error_message TEXT,
    completed_at TIMESTAMPTZ,
    UNIQUE (notification_job_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS public.notification_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_code TEXT NOT NULL UNIQUE,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    is_test_mode BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.notification_provider_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id UUID NOT NULL REFERENCES public.notification_providers(id),
    country_code CHAR(2),
    channel TEXT NOT NULL,
    environment TEXT NOT NULL,
    secret_reference TEXT,
    sender_identifier TEXT,
    configuration JSONB NOT NULL DEFAULT '{}'::JSONB,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE
);


-- Existing notification engine delivery-event ledger (migration 019 contract).
CREATE TABLE public.notification_delivery_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_job_id UUID NOT NULL REFERENCES public.notification_jobs(id) ON DELETE RESTRICT,
    notification_attempt_id UUID REFERENCES public.notification_attempts(id) ON DELETE SET NULL,
    provider_id UUID REFERENCES public.notification_providers(id) ON DELETE SET NULL,
    provider_event_id TEXT,
    event_type TEXT NOT NULL CHECK (
        event_type IN ('accepted','sent','delivered','read','failed','undelivered','replied','acknowledged','expired','cancelled','unknown')
    ),
    event_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    provider_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_notification_delivery_provider_event
ON public.notification_delivery_events (provider_id, provider_event_id)
WHERE provider_event_id IS NOT NULL;

CREATE INDEX idx_notification_delivery_job
ON public.notification_delivery_events (notification_job_id, event_timestamp DESC);


-- Existing customer inbox contract from migration 019. This fixture
-- supplies the baseline table-wide grants and own-row RLS policy so
-- migration 043 can prove that it narrows, rather than replaces, them.
CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE SQL
STABLE
AS $function$
    SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', TRUE), '')::UUID;
$function$;

CREATE TABLE public.notification_inbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    notification_job_id UUID REFERENCES public.notification_jobs(id) ON DELETE SET NULL,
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
    CONSTRAINT notification_inbox_read_check CHECK (
        (is_read = FALSE AND read_at IS NULL)
        OR (is_read = TRUE AND read_at IS NOT NULL)
    )
);

ALTER TABLE public.notification_inbox ENABLE ROW LEVEL SECURITY;

CREATE POLICY notification_inbox_select_own
ON public.notification_inbox
FOR SELECT TO authenticated
USING (user_id = (SELECT auth.uid()));

CREATE POLICY notification_inbox_update_own
ON public.notification_inbox
FOR UPDATE TO authenticated
USING (user_id = (SELECT auth.uid()))
WITH CHECK (user_id = (SELECT auth.uid()));

GRANT SELECT, UPDATE ON public.notification_inbox TO authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
