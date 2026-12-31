-- Minimal isolated contract fixture for migration 035 notification providers.

CREATE TABLE public.notification_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_code TEXT NOT NULL UNIQUE,
    provider_name TEXT NOT NULL,
    provider_type TEXT NOT NULL CHECK (
        provider_type IN ('whatsapp', 'sms', 'email', 'push', 'voice', 'multi_channel')
    ),
    supported_channels TEXT[] NOT NULL DEFAULT '{}',
    website_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    is_test_mode BOOLEAN NOT NULL DEFAULT TRUE,
    priority INTEGER NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.notification_provider_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id UUID NOT NULL REFERENCES public.notification_providers(id) ON DELETE RESTRICT,
    country_code CHAR(2),
    currency_code CHAR(3),
    channel TEXT NOT NULL CHECK (
        channel IN ('whatsapp', 'sms', 'email', 'push', 'automated_voice_call')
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
    CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
    CONSTRAINT notification_provider_config_currency_check
    CHECK (currency_code IS NULL OR currency_code ~ '^[A-Z]{3}$')
);

CREATE UNIQUE INDEX idx_notification_provider_configs_primary
ON public.notification_provider_configs (
    provider_id, country_code, channel, environment
)
WHERE is_primary = TRUE;
