-- Isolated schema contract for migration 031.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.countries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    iso2 CHAR(2) NOT NULL UNIQUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE public.currencies (
    currency_code CHAR(3) PRIMARY KEY,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE public.payment_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_code TEXT NOT NULL UNIQUE,
    provider_name TEXT NOT NULL,
    provider_description TEXT,
    supports_collections BOOLEAN NOT NULL DEFAULT FALSE,
    supports_payouts BOOLEAN NOT NULL DEFAULT FALSE,
    supports_refunds BOOLEAN NOT NULL DEFAULT FALSE,
    supports_webhooks BOOLEAN NOT NULL DEFAULT FALSE,
    supports_payment_verification BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE public.payment_provider_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    country_id UUID NOT NULL REFERENCES public.countries(id),
    provider_id UUID NOT NULL REFERENCES public.payment_providers(id),
    currency_code CHAR(3) NOT NULL REFERENCES public.currencies(currency_code),
    payment_method TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 100,
    is_primary BOOLEAN NOT NULL DEFAULT FALSE,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
    minimum_amount_minor BIGINT,
    maximum_amount_minor BIGINT,
    public_config JSONB NOT NULL DEFAULT '{}'::JSONB,
    credential_secret_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (country_id, provider_id, currency_code, payment_method)
);

CREATE UNIQUE INDEX idx_one_primary_payment_provider
ON public.payment_provider_configs(country_id, currency_code, payment_method)
WHERE is_primary = TRUE;

INSERT INTO public.countries (iso2, is_active)
VALUES ('NG', TRUE);

INSERT INTO public.currencies (currency_code, is_active)
VALUES ('NGN', TRUE);

-- An existing primary card route must not be displaced by the seed.
INSERT INTO public.payment_providers (
    provider_code, provider_name, supports_collections
)
VALUES ('existing-provider', 'Existing Provider', TRUE);

INSERT INTO public.payment_provider_configs (
    country_id, provider_id, currency_code, payment_method,
    is_primary, is_enabled
)
SELECT c.id, p.id, 'NGN', 'card', TRUE, TRUE
FROM public.countries c
CROSS JOIN public.payment_providers p
WHERE c.iso2 = 'NG'
  AND p.provider_code = 'existing-provider';
