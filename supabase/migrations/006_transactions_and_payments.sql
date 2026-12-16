
-- ============================================================
-- REWARIO
-- STAGE 9.8.6
-- PAYMENT TRANSACTIONS, PAYMENT PROVIDERS
-- AND PAYMENT VERIFICATION
--
-- Migration: 006_transactions_and_payments.sql
--
-- Supports:
-- 1. Multi-country payment processing
-- 2. Multiple payment providers per country
-- 3. Primary and backup payment providers
-- 4. Multi-currency payment transactions
-- 5. Payment verification and provider references
-- 6. Idempotent payment processing
-- 7. Immutable payment event history
-- 8. Full and partial refunds
-- 9. Future collection and payout integrations
--
-- SECURITY:
-- Provider credentials must NEVER be stored in these tables.
-- Store credentials in Supabase Edge Function secrets
-- or an appropriate secure secrets vault.
-- ============================================================


-- ============================================================
-- 1. CURRENCY REGISTRY
-- ============================================================

CREATE TABLE IF NOT EXISTS public.currencies (
    currency_code CHAR(3) PRIMARY KEY,

    currency_name TEXT NOT NULL,

    currency_symbol TEXT,

    minor_unit_exponent SMALLINT NOT NULL DEFAULT 2
        CHECK (
            minor_unit_exponent BETWEEN 0 AND 4
        ),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


INSERT INTO public.currencies (
    currency_code,
    currency_name,
    currency_symbol,
    minor_unit_exponent
)
VALUES
    ('NGN', 'Nigerian Naira', '₦', 2),
    ('GHS', 'Ghanaian Cedi', 'GH₵', 2),
    ('USD', 'United States Dollar', '$', 2),
    ('GBP', 'British Pound Sterling', '£', 2),
    ('EUR', 'Euro', '€', 2)
ON CONFLICT (currency_code)
DO NOTHING;


CREATE TRIGGER set_currencies_updated_at
BEFORE UPDATE ON public.currencies
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.currencies IS
'Supported currency registry. Amounts in financial tables are stored in the currency minor unit.';


-- ============================================================
-- 2. PAYMENT PROVIDERS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_providers (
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

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT payment_provider_code_format
        CHECK (
            provider_code ~ '^[a-z0-9_-]+$'
        )
);


CREATE INDEX IF NOT EXISTS idx_payment_providers_active
ON public.payment_providers (is_active);


CREATE TRIGGER set_payment_providers_updated_at
BEFORE UPDATE ON public.payment_providers
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.payment_providers IS
'Internal registry of payment providers supporting collections, payouts, refunds and verification.';


-- ============================================================
-- 3. COUNTRY PAYMENT PROVIDER CONFIGURATIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_provider_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    country_id UUID NOT NULL
        REFERENCES public.countries(id)
        ON DELETE RESTRICT,

    provider_id UUID NOT NULL
        REFERENCES public.payment_providers(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    payment_method TEXT NOT NULL,

    priority INTEGER NOT NULL DEFAULT 100
        CHECK (priority > 0),

    is_primary BOOLEAN NOT NULL DEFAULT FALSE,

    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,

    maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,

    minimum_amount_minor BIGINT
        CHECK (
            minimum_amount_minor IS NULL
            OR minimum_amount_minor >= 0
        ),

    maximum_amount_minor BIGINT
        CHECK (
            maximum_amount_minor IS NULL
            OR maximum_amount_minor > 0
        ),

    -- Non-secret provider-specific settings only.
    -- Never store API secret values here.
    public_config JSONB NOT NULL DEFAULT '{}'::JSONB,

    -- Optional reference to a Supabase secret name.
    -- This stores the secret's NAME, not its actual value.
    credential_secret_name TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT payment_method_supported
        CHECK (
            payment_method IN (
                'card',
                'bank_transfer',
                'bank_account',
                'ussd',
                'mobile_money',
                'wallet',
                'other'
            )
        ),

    CONSTRAINT payment_amount_range_valid
        CHECK (
            maximum_amount_minor IS NULL
            OR minimum_amount_minor IS NULL
            OR maximum_amount_minor >= minimum_amount_minor
        ),

    CONSTRAINT unique_country_provider_currency_method
        UNIQUE (
            country_id,
            provider_id,
            currency_code,
            payment_method
        )
);


-- Only one primary provider for each country's
-- currency and payment method.

CREATE UNIQUE INDEX IF NOT EXISTS
idx_one_primary_payment_provider
ON public.payment_provider_configs (
    country_id,
    currency_code,
    payment_method
)
WHERE is_primary = TRUE;


CREATE INDEX IF NOT EXISTS
idx_payment_provider_configs_routing
ON public.payment_provider_configs (
    country_id,
    currency_code,
    payment_method,
    is_enabled,
    priority
);


CREATE INDEX IF NOT EXISTS
idx_payment_provider_configs_provider
ON public.payment_provider_configs (provider_id);


CREATE TRIGGER set_payment_provider_configs_updated_at
BEFORE UPDATE ON public.payment_provider_configs
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.payment_provider_configs IS
'Country-specific provider routing, supported currencies, payment methods and non-secret configuration.';


-- ============================================================
-- 4. PAYMENT TRANSACTIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    country_id UUID NOT NULL
        REFERENCES public.countries(id)
        ON DELETE RESTRICT,

    provider_id UUID
        REFERENCES public.payment_providers(id)
        ON DELETE RESTRICT,

    provider_config_id UUID
        REFERENCES public.payment_provider_configs(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    currency_exponent SMALLINT NOT NULL
        CHECK (
            currency_exponent BETWEEN 0 AND 4
        ),

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    refunded_amount_minor BIGINT NOT NULL DEFAULT 0
        CHECK (refunded_amount_minor >= 0),

    payment_method TEXT NOT NULL,

    payment_purpose TEXT NOT NULL,

    status TEXT NOT NULL DEFAULT 'created',

    -- Rewario's own transaction reference.
    merchant_reference TEXT NOT NULL UNIQUE,

    -- Provider-generated transaction reference.
    provider_reference TEXT,

    -- Prevents duplicate payment creation requests.
    idempotency_key TEXT NOT NULL,

    -- Optional link to a future gift, order or purchase.
    related_entity_type TEXT,

    related_entity_id UUID,

    customer_email TEXT,

    customer_phone TEXT,

    failure_code TEXT,

    failure_message TEXT,

    provider_response_summary JSONB NOT NULL DEFAULT '{}'::JSONB,

    initiated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    paid_at TIMESTAMPTZ,

    expires_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT payment_transaction_status_valid
        CHECK (
            status IN (
                'created',
                'pending',
                'processing',
                'succeeded',
                'failed',
                'cancelled',
                'expired',
                'partially_refunded',
                'refunded'
            )
        ),

    CONSTRAINT payment_transaction_method_valid
        CHECK (
            payment_method IN (
                'card',
                'bank_transfer',
                'bank_account',
                'ussd',
                'mobile_money',
                'wallet',
                'other'
            )
        ),

    CONSTRAINT payment_transaction_purpose_valid
        CHECK (
            payment_purpose IN (
                'credit_top_up',
                'gift_purchase',
                'surprise_purchase',
                'marketplace_purchase',
                'utility_purchase',
                'travel_purchase',
                'mobility_purchase',
                'corporate_purchase',
                'other'
            )
        ),

    CONSTRAINT payment_related_entity_valid
        CHECK (
            (
                related_entity_type IS NULL
                AND related_entity_id IS NULL
            )
            OR
            (
                related_entity_type IS NOT NULL
                AND related_entity_id IS NOT NULL
            )
        ),

    CONSTRAINT payment_related_entity_type_valid
        CHECK (
            related_entity_type IS NULL
            OR related_entity_type IN (
                'gift',
                'surprise_order',
                'marketplace_order',
                'utility_purchase',
                'travel_booking',
                'mobility_booking',
                'corporate_order',
                'credit_account',
                'other'
            )
        ),

    CONSTRAINT payment_refunded_amount_valid
        CHECK (
            refunded_amount_minor <= amount_minor
        ),

    CONSTRAINT payment_user_idempotency_unique
        UNIQUE (user_id, idempotency_key),

    CONSTRAINT payment_provider_config_consistency
        CHECK (
            provider_config_id IS NULL
            OR provider_id IS NOT NULL
        )
);


CREATE UNIQUE INDEX IF NOT EXISTS
idx_payment_provider_reference_unique
ON public.payment_transactions (
    provider_id,
    provider_reference
)
WHERE provider_reference IS NOT NULL;


CREATE INDEX IF NOT EXISTS
idx_payment_transactions_user
ON public.payment_transactions (
    user_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_payment_transactions_status
ON public.payment_transactions (
    status,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_payment_transactions_country
ON public.payment_transactions (
    country_id,
    currency_code,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_payment_transactions_related_entity
ON public.payment_transactions (
    related_entity_type,
    related_entity_id
)
WHERE related_entity_id IS NOT NULL;


CREATE INDEX IF NOT EXISTS
idx_payment_transactions_merchant_reference
ON public.payment_transactions (merchant_reference);


CREATE TRIGGER set_payment_transactions_updated_at
BEFORE UPDATE ON public.payment_transactions
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.payment_transactions IS
'Central Rewario payment transaction records for all countries, products and supported payment providers.';


COMMENT ON COLUMN public.payment_transactions.amount_minor IS
'Payment amount in the smallest unit of the transaction currency.';


COMMENT ON COLUMN public.payment_transactions.currency_exponent IS
'Decimal exponent used to interpret amount_minor for this transaction.';


COMMENT ON COLUMN public.payment_transactions.provider_response_summary IS
'Sanitized provider response information only. Never store card credentials, secrets or sensitive authentication data.';


-- ============================================================
-- 5. PAYMENT EVENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    transaction_id UUID NOT NULL
        REFERENCES public.payment_transactions(id)
        ON DELETE RESTRICT,

    provider_id UUID
        REFERENCES public.payment_providers(id)
        ON DELETE RESTRICT,

    event_type TEXT NOT NULL,

    event_source TEXT NOT NULL,

    provider_event_id TEXT,

    idempotency_key TEXT,

    processing_status TEXT NOT NULL DEFAULT 'recorded',

    -- Store only sanitized event information.
    payload_summary JSONB NOT NULL DEFAULT '{}'::JSONB,

    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    processed_at TIMESTAMPTZ,

    CONSTRAINT payment_event_source_valid
        CHECK (
            event_source IN (
                'api',
                'webhook',
                'verification',
                'admin',
                'system'
            )
        ),

    CONSTRAINT payment_event_processing_status_valid
        CHECK (
            processing_status IN (
                'recorded',
                'processing',
                'processed',
                'ignored',
                'failed'
            )
        )
);


CREATE UNIQUE INDEX IF NOT EXISTS
idx_payment_provider_event_unique
ON public.payment_events (
    provider_id,
    provider_event_id
)
WHERE provider_event_id IS NOT NULL;


CREATE UNIQUE INDEX IF NOT EXISTS
idx_payment_event_idempotency_unique
ON public.payment_events (idempotency_key)
WHERE idempotency_key IS NOT NULL;


CREATE INDEX IF NOT EXISTS
idx_payment_events_transaction
ON public.payment_events (
    transaction_id,
    received_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_payment_events_status
ON public.payment_events (
    processing_status,
    received_at DESC
);


COMMENT ON TABLE public.payment_events IS
'Payment event history for provider webhooks, verification results, API operations and administrative actions.';


-- ============================================================
-- 6. PAYMENT REFUNDS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_refunds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    transaction_id UUID NOT NULL
        REFERENCES public.payment_transactions(id)
        ON DELETE RESTRICT,

    provider_id UUID
        REFERENCES public.payment_providers(id)
        ON DELETE RESTRICT,

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    status TEXT NOT NULL DEFAULT 'requested',

    refund_reference TEXT NOT NULL UNIQUE,

    provider_refund_reference TEXT,

    idempotency_key TEXT NOT NULL UNIQUE,

    reason TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    processed_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT payment_refund_status_valid
        CHECK (
            status IN (
                'requested',
                'pending',
                'succeeded',
                'failed',
                'cancelled'
            )
        )
);


CREATE UNIQUE INDEX IF NOT EXISTS
idx_payment_provider_refund_reference_unique
ON public.payment_refunds (
    provider_id,
    provider_refund_reference
)
WHERE provider_refund_reference IS NOT NULL;


CREATE INDEX IF NOT EXISTS
idx_payment_refunds_transaction
ON public.payment_refunds (
    transaction_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_payment_refunds_status
ON public.payment_refunds (
    status,
    created_at DESC
);


CREATE TRIGGER set_payment_refunds_updated_at
BEFORE UPDATE ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


COMMENT ON TABLE public.payment_refunds IS
'Full and partial payment refund requests and provider refund processing records.';


-- ============================================================
-- 7. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.currencies
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_providers
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_provider_configs
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_transactions
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_events
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_refunds
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 8. REMOVE DEFAULT ACCESS
-- ============================================================

REVOKE ALL ON TABLE public.currencies
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.payment_providers
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.payment_provider_configs
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.payment_transactions
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.payment_events
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.payment_refunds
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 9. CURRENCY ACCESS
-- ============================================================

GRANT SELECT ON TABLE public.currencies
TO anon, authenticated;

CREATE POLICY currencies_read_active
ON public.currencies
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
);


GRANT SELECT, INSERT, UPDATE
ON TABLE public.currencies
TO service_role;


-- ============================================================
-- 10. PAYMENT PROVIDER ACCESS
-- ============================================================

GRANT SELECT, INSERT, UPDATE
ON TABLE public.payment_providers
TO service_role;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.payment_provider_configs
TO service_role;


-- ============================================================
-- 11. PAYMENT TRANSACTION ACCESS
-- ============================================================

GRANT SELECT
ON TABLE public.payment_transactions
TO authenticated;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.payment_transactions
TO service_role;


CREATE POLICY payment_transactions_read_own
ON public.payment_transactions
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
);


-- Authenticated users cannot directly:
-- - Create payment records
-- - Mark payments as successful
-- - Change payment amounts
-- - Change provider references
-- - Delete payment records
--
-- These operations must go through secure backend functions.


-- ============================================================
-- 12. PAYMENT EVENT ACCESS
-- ============================================================

GRANT SELECT, INSERT
ON TABLE public.payment_events
TO service_role;

-- No direct authenticated or anonymous access.
-- Payment event records are intended for backend processing
-- and authorized administrative inspection.


-- ============================================================
-- 13. PAYMENT REFUND ACCESS
-- ============================================================

GRANT SELECT
ON TABLE public.payment_refunds
TO authenticated;

GRANT SELECT, INSERT, UPDATE
ON TABLE public.payment_refunds
TO service_role;


CREATE POLICY payment_refunds_read_own
ON public.payment_refunds
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.payment_transactions AS payment
        WHERE payment.id = payment_refunds.transaction_id
          AND payment.user_id = (SELECT auth.uid())
    )
);


-- ============================================================
-- 14. SERVICE ROLE FINANCIAL ACCESS
-- ============================================================

-- Service role receives the access needed by trusted
-- Supabase Edge Functions and backend operations.

GRANT USAGE ON SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE
ON public.payment_transactions
TO service_role;

GRANT SELECT, INSERT
ON public.payment_events
TO service_role;

GRANT SELECT, INSERT, UPDATE
ON public.payment_refunds
TO service_role;


-- ============================================================
-- 15. FINAL SECURITY RESTRICTIONS
-- ============================================================

-- No public execution permissions are granted to payment
-- processing functions by this migration.
--
-- Future payment Edge Functions must:
-- 1. Authenticate the initiating user.
-- 2. Validate country, currency and amount.
-- 3. Select an enabled provider configuration.
-- 4. Use secrets stored outside the database.
-- 5. Create transactions using service-role access.
-- 6. Verify payments server-to-server.
-- 7. Validate provider webhook signatures.
-- 8. Check provider reference, amount and currency.
-- 9. Record events idempotently.
-- 10. Update payment status only after verification.
--
-- Browser redirects must never independently mark
-- a transaction as successful.
--
-- Refund processing must verify that the original payment
-- succeeded and that cumulative successful refunds do not
-- exceed the original payment amount.


-- ============================================================
-- END OF STAGE 9.8.6
-- ============================================================

