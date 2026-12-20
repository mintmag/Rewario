-- ============================================================
-- REWARIO
-- STAGE 9.5.47
-- MIGRATION 046 — GIFT REDEMPTION CATALOGUE, RESERVATIONS AND ORDERS
--
-- Gift value is reserved when a recipient submits a redemption
-- request. It is debited from the immutable ledger only after a
-- trusted fulfiller confirms fulfilment. Failed/cancelled orders
-- release their reservation without moving gift value.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. RESERVATION BALANCE ON GIFT VALUE ACCOUNTS
-- ------------------------------------------------------------

ALTER TABLE public.gift_value_accounts
ADD COLUMN IF NOT EXISTS reserved_balance_minor BIGINT NOT NULL DEFAULT 0;

DO $constraint$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'public.gift_value_accounts'::regclass
          AND conname = 'gift_value_account_reserved_balance_valid'
    ) THEN
        ALTER TABLE public.gift_value_accounts
        ADD CONSTRAINT gift_value_account_reserved_balance_valid
        CHECK (
            reserved_balance_minor >= 0
            AND reserved_balance_minor <= balance_minor
        );
    END IF;
END;
$constraint$;

COMMENT ON COLUMN public.gift_value_accounts.reserved_balance_minor IS
'Gift value reserved for pending redemption orders. It remains in the account balance until a trusted fulfiller confirms fulfilment.';


-- ------------------------------------------------------------
-- 2. REDEMPTION OPTION CATALOGUE
-- Supplier product procurement and partner redemption remain
-- distinct. This catalogue describes recipient redemption routes.
-- All seeded options are disabled until fulfilment is configured.
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.gift_redemption_options (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    option_code TEXT NOT NULL UNIQUE
        CHECK (option_code ~ '^[a-z0-9_]{3,80}$'),

    display_name TEXT NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(display_name)) BETWEEN 2 AND 120),

    description TEXT,

    redemption_type TEXT NOT NULL
        CHECK (redemption_type IN ('airtime','data','voucher','partner_service')),

    country_code CHAR(2) NOT NULL DEFAULT 'NG',

    currency_code CHAR(3) NOT NULL
        REFERENCES public.currencies(currency_code)
        ON DELETE RESTRICT,

    minimum_amount_minor BIGINT NOT NULL DEFAULT 100
        CHECK (minimum_amount_minor > 0),

    maximum_amount_minor BIGINT
        CHECK (maximum_amount_minor IS NULL OR maximum_amount_minor >= minimum_amount_minor),

    fulfillment_mode TEXT NOT NULL DEFAULT 'manual'
        CHECK (fulfillment_mode IN ('manual','api')),

    requires_phone BOOLEAN NOT NULL DEFAULT FALSE,

    requires_network BOOLEAN NOT NULL DEFAULT FALSE,

    requires_offer BOOLEAN NOT NULL DEFAULT FALSE,

    details_schema JSONB NOT NULL DEFAULT '{}'::JSONB
        CHECK (pg_catalog.jsonb_typeof(details_schema) = 'object'),

    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,

    display_order INTEGER NOT NULL DEFAULT 0,

    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS gift_redemption_options_active_idx
ON public.gift_redemption_options(country_code, currency_code, display_order)
WHERE is_enabled = TRUE;

DROP TRIGGER IF EXISTS gift_redemption_options_set_updated_at
ON public.gift_redemption_options;

CREATE TRIGGER gift_redemption_options_set_updated_at
BEFORE UPDATE ON public.gift_redemption_options
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

INSERT INTO public.gift_redemption_options (
    option_code, display_name, description, redemption_type,
    country_code, currency_code, minimum_amount_minor,
    fulfillment_mode, requires_phone, requires_network, requires_offer,
    details_schema, is_enabled, display_order
)
VALUES
(
    'airtime_ng',
    'Airtime',
    'Convert part of the gift value into mobile airtime.',
    'airtime',
    'NG',
    'NGN',
    100,
    'manual',
    TRUE,
    TRUE,
    FALSE,
    '{"required":["phone_number","network"],"network_values":["mtn","glo","airtel","9mobile"]}'::JSONB,
    FALSE,
    10
),
(
    'data_ng',
    'Mobile data',
    'Convert part of the gift value into a mobile data bundle.',
    'data',
    'NG',
    'NGN',
    100,
    'manual',
    TRUE,
    TRUE,
    TRUE,
    '{"required":["phone_number","network","offer_reference"],"network_values":["mtn","glo","airtel","9mobile"]}'::JSONB,
    FALSE,
    20
),
(
    'merchant_voucher_ng',
    'Merchant voucher',
    'Redeem part of the gift value for a voucher from an enabled merchant.',
    'voucher',
    'NG',
    'NGN',
    100,
    'manual',
    FALSE,
    FALSE,
    TRUE,
    '{"required":["offer_reference"]}'::JSONB,
    FALSE,
    30
),
(
    'partner_service_ng',
    'Partner service',
    'Apply part of the gift value to an enabled partner service.',
    'partner_service',
    'NG',
    'NGN',
    100,
    'manual',
    FALSE,
    FALSE,
    TRUE,
    '{"required":["offer_reference"]}'::JSONB,
    FALSE,
    40
)
ON CONFLICT (option_code) DO NOTHING;

COMMENT ON TABLE public.gift_redemption_options IS
'Recipient-facing redemption channels. Options are disabled until their merchant/provider fulfilment route is configured and approved.';


-- ------------------------------------------------------------
-- 3. REDEMPTION ORDERS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.gift_redemption_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    option_id UUID NOT NULL
        REFERENCES public.gift_redemption_options(id)
        ON DELETE RESTRICT,

    authorization_session_id UUID NOT NULL
        REFERENCES public.gift_access_sessions(id)
        ON DELETE RESTRICT,

    recipient_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    option_code_snapshot TEXT NOT NULL,

    option_name_snapshot TEXT NOT NULL,

    redemption_type_snapshot TEXT NOT NULL,

    amount_minor BIGINT NOT NULL
        CHECK (amount_minor > 0),

    currency_code CHAR(3) NOT NULL,

    details JSONB NOT NULL DEFAULT '{}'::JSONB
        CHECK (pg_catalog.jsonb_typeof(details) = 'object'),

    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','processing','fulfilled','failed','cancelled')),

    idempotency_key TEXT NOT NULL UNIQUE
        CHECK (pg_catalog.length(pg_catalog.btrim(idempotency_key)) BETWEEN 16 AND 200),

    ledger_entry_id UUID
        REFERENCES public.gift_value_ledger_entries(id)
        ON DELETE RESTRICT,

    provider_reference TEXT,

    failure_reason TEXT,

    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    fulfilled_at TIMESTAMPTZ,

    failed_at TIMESTAMPTZ,

    cancelled_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS gift_redemption_orders_gift_created_idx
ON public.gift_redemption_orders(gift_id, created_at DESC);

CREATE INDEX IF NOT EXISTS gift_redemption_orders_status_created_idx
ON public.gift_redemption_orders(status, created_at);

CREATE INDEX IF NOT EXISTS gift_redemption_orders_option_idx
ON public.gift_redemption_orders(option_id, status);

DROP TRIGGER IF EXISTS gift_redemption_orders_set_updated_at
ON public.gift_redemption_orders;

CREATE TRIGGER gift_redemption_orders_set_updated_at
BEFORE UPDATE ON public.gift_redemption_orders
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();

COMMENT ON TABLE public.gift_redemption_orders IS
'Recipient redemption requests. Value is reserved at request time and debited only after trusted fulfilment confirmation.';


-- ------------------------------------------------------------
-- 4. UPDATE THE ATOMIC GIFT LEDGER TO RESPECT RESERVED VALUE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.post_gift_value_ledger_entry(
    p_account_id UUID,
    p_gift_id UUID,
    p_entry_type TEXT,
    p_direction TEXT,
    p_amount_minor BIGINT,
    p_idempotency_key TEXT,
    p_reference_type TEXT DEFAULT NULL,
    p_reference_id UUID DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::JSONB,
    p_created_by UUID DEFAULT NULL
)
RETURNS public.gift_value_ledger_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_account public.gift_value_accounts%ROWTYPE;
    v_existing public.gift_value_ledger_entries%ROWTYPE;
    v_entry public.gift_value_ledger_entries%ROWTYPE;
    v_new_balance BIGINT;
    v_available_balance BIGINT;
BEGIN
    IF p_account_id IS NULL OR p_gift_id IS NULL OR p_entry_type IS NULL
       OR p_direction IS NULL OR p_amount_minor IS NULL OR p_idempotency_key IS NULL
    THEN
        RAISE EXCEPTION 'Required gift ledger parameters are missing';
    END IF;

    IF p_amount_minor <= 0 THEN
        RAISE EXCEPTION 'Gift ledger amount must be greater than zero';
    END IF;

    IF pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
       OR pg_catalog.length(p_idempotency_key) > 200
    THEN
        RAISE EXCEPTION 'Gift ledger idempotency key is invalid';
    END IF;

    IF p_metadata IS NULL OR pg_catalog.jsonb_typeof(p_metadata) <> 'object' THEN
        RAISE EXCEPTION 'Gift ledger metadata must be a JSON object';
    END IF;

    IF NOT (
        (p_entry_type IN ('issuance','refund') AND p_direction = 'credit')
        OR (p_entry_type IN ('redemption','expiry') AND p_direction = 'debit')
        OR (p_entry_type IN ('adjustment','reversal') AND p_direction IN ('credit','debit'))
    ) THEN
        RAISE EXCEPTION 'Invalid gift ledger entry type and direction';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(p_idempotency_key, 0)
    );

    SELECT * INTO v_existing
    FROM public.gift_value_ledger_entries
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing.account_id <> p_account_id
           OR v_existing.gift_id <> p_gift_id
           OR v_existing.amount_minor <> p_amount_minor
           OR v_existing.entry_type <> p_entry_type
           OR v_existing.direction <> p_direction
        THEN
            RAISE EXCEPTION 'Idempotency key was already used with different gift ledger parameters';
        END IF;
        RETURN v_existing;
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE id = p_account_id AND gift_id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift value account not found';
    END IF;

    IF v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Gift value account is not active';
    END IF;

    v_available_balance := v_account.balance_minor - v_account.reserved_balance_minor;

    IF p_direction = 'credit' THEN
        v_new_balance := v_account.balance_minor + p_amount_minor;
    ELSE
        IF v_available_balance < p_amount_minor THEN
            RAISE EXCEPTION 'Insufficient unreserved gift value balance';
        END IF;
        v_new_balance := v_account.balance_minor - p_amount_minor;
    END IF;

    UPDATE public.gift_value_accounts
    SET balance_minor = v_new_balance,
        updated_at = pg_catalog.now()
    WHERE id = p_account_id;

    UPDATE public.digital_gifts
    SET remaining_value_minor = v_new_balance - v_account.reserved_balance_minor,
        updated_at = pg_catalog.now()
    WHERE id = p_gift_id;

    INSERT INTO public.gift_value_ledger_entries (
        account_id, gift_id, currency_code, entry_type, direction,
        amount_minor, balance_after_minor, idempotency_key,
        reference_type, reference_id, description, metadata, created_by
    )
    VALUES (
        p_account_id, p_gift_id, v_account.currency_code, p_entry_type, p_direction,
        p_amount_minor, v_new_balance, p_idempotency_key,
        p_reference_type, p_reference_id, p_description, p_metadata, p_created_by
    )
    RETURNING * INTO v_entry;

    RETURN v_entry;
END;
$function$;

REVOKE ALL ON FUNCTION public.post_gift_value_ledger_entry(
    UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, JSONB, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.post_gift_value_ledger_entry(
    UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, JSONB, UUID
) TO service_role;


-- ------------------------------------------------------------
-- 5. RESERVE GIFT VALUE FOR A REDEMPTION ORDER
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_gift_redemption_order(
    p_gift_id UUID,
    p_access_token_hash TEXT,
    p_option_id UUID,
    p_amount_minor BIGINT,
    p_details JSONB,
    p_idempotency_key TEXT,
    p_recipient_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_session public.gift_access_sessions%ROWTYPE;
    v_option public.gift_redemption_options%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_order public.gift_redemption_orders%ROWTYPE;
    v_available BIGINT;
    v_new_reserved BIGINT;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_gift_id IS NULL OR p_option_id IS NULL
       OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}$'
       OR p_amount_minor IS NULL OR p_amount_minor <= 0
       OR p_details IS NULL OR pg_catalog.jsonb_typeof(p_details) <> 'object'
       OR pg_catalog.octet_length(p_details::TEXT) > 4096
       OR p_details ?| ARRAY['reveal_pin','redemption_secret','access_token','session_token']
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) NOT BETWEEN 16 AND 200
    THEN
        RAISE EXCEPTION 'Gift redemption order request is invalid';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(p_idempotency_key, 0)
    );

    SELECT * INTO v_gift
    FROM public.digital_gifts
    WHERE id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND OR v_gift.status NOT IN ('opened','partially_redeemed')
       OR (v_gift.expires_at IS NOT NULL AND v_gift.expires_at <= v_now)
    THEN
        RAISE EXCEPTION 'Gift is unavailable for redemption';
    END IF;

    SELECT * INTO v_session
    FROM public.gift_access_sessions
    WHERE gift_id = p_gift_id
      AND access_token_hash = p_access_token_hash
      AND session_scope = 'redemption'
      AND session_status = 'active'
      AND expires_at > v_now
      AND revoked_at IS NULL
      AND (recipient_user_id IS NULL OR recipient_user_id = p_recipient_user_id)
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Redemption authorization session is invalid or expired';
    END IF;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_order.gift_id <> p_gift_id
           OR v_order.option_id <> p_option_id
           OR v_order.amount_minor <> p_amount_minor
           OR v_order.details <> p_details
        THEN
            RAISE EXCEPTION 'Redemption idempotency key belongs to a different request';
        END IF;

        SELECT * INTO v_account
        FROM public.gift_value_accounts
        WHERE gift_id = p_gift_id;

        RETURN pg_catalog.jsonb_build_object(
            'order_id', v_order.id,
            'status', v_order.status,
            'amount_minor', v_order.amount_minor::TEXT,
            'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
            'currency_code', v_order.currency_code,
            'option_code', v_order.option_code_snapshot,
            'option_name', v_order.option_name_snapshot,
            'replayed', TRUE
        );
    END IF;

    SELECT * INTO v_option
    FROM public.gift_redemption_options
    WHERE id = p_option_id AND is_enabled = TRUE
    FOR SHARE;

    IF NOT FOUND
       OR v_option.currency_code <> v_gift.currency_code
       OR v_option.country_code <> 'NG'
       OR p_amount_minor < v_option.minimum_amount_minor
       OR (v_option.maximum_amount_minor IS NOT NULL AND p_amount_minor > v_option.maximum_amount_minor)
    THEN
        RAISE EXCEPTION 'Selected gift redemption option is unavailable for this gift';
    END IF;

    IF v_option.requires_phone AND COALESCE(p_details->>'phone_number','') !~ '^\+[1-9][0-9]{7,14}$' THEN
        RAISE EXCEPTION 'A valid recipient phone number is required for this option';
    END IF;

    IF v_option.requires_network AND COALESCE(p_details->>'network','') NOT IN ('mtn','glo','airtel','9mobile') THEN
        RAISE EXCEPTION 'A supported mobile network is required for this option';
    END IF;

    IF v_option.requires_offer AND COALESCE(p_details->>'offer_reference','') = '' THEN
        RAISE EXCEPTION 'A valid redemption offer reference is required for this option';
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE gift_id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND OR v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Gift value account is unavailable';
    END IF;

    v_available := v_account.balance_minor - v_account.reserved_balance_minor;
    IF v_available < p_amount_minor THEN
        RAISE EXCEPTION 'Requested amount exceeds the available gift value';
    END IF;

    INSERT INTO public.gift_redemption_orders (
        gift_id, option_id, authorization_session_id, recipient_user_id,
        option_code_snapshot, option_name_snapshot, redemption_type_snapshot,
        amount_minor, currency_code, details, status, idempotency_key
    )
    VALUES (
        p_gift_id, p_option_id, v_session.id, p_recipient_user_id,
        v_option.option_code, v_option.display_name, v_option.redemption_type,
        p_amount_minor, v_gift.currency_code, p_details, 'pending', p_idempotency_key
    )
    RETURNING * INTO v_order;

    v_new_reserved := v_account.reserved_balance_minor + p_amount_minor;

    UPDATE public.gift_value_accounts
    SET reserved_balance_minor = v_new_reserved,
        updated_at = v_now
    WHERE id = v_account.id;

    UPDATE public.digital_gifts
    SET remaining_value_minor = v_account.balance_minor - v_new_reserved,
        updated_at = v_now
    WHERE id = p_gift_id;

    UPDATE public.gift_access_sessions
    SET last_used_at = v_now
    WHERE id = v_session.id;

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, actor_user_id, event_visibility,
        event_source, description, metadata
    )
    VALUES (
        p_gift_id, 'gift_redemption_requested', 'recipient', p_recipient_user_id,
        'sender_and_recipient', 'edge_function',
        'Recipient requested a redemption using part of the gift value.',
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'redemption_type', v_option.redemption_type,
            'amount_minor', p_amount_minor::TEXT,
            'reserved_value_only', TRUE
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'order_id', v_order.id,
        'status', v_order.status,
        'amount_minor', v_order.amount_minor::TEXT,
        'available_value_minor', (v_account.balance_minor - v_new_reserved)::TEXT,
        'currency_code', v_order.currency_code,
        'option_code', v_order.option_code_snapshot,
        'option_name', v_order.option_name_snapshot,
        'replayed', FALSE
    );
END;
$function$;


-- ------------------------------------------------------------
-- 6. CONFIRM FULFILMENT AND DEBIT RESERVED GIFT VALUE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fulfill_gift_redemption_order(
    p_order_id UUID,
    p_provider_reference TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_order public.gift_redemption_orders%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_entry public.gift_value_ledger_entries%ROWTYPE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_order_id IS NULL OR (p_provider_reference IS NOT NULL AND pg_catalog.length(p_provider_reference) > 200) THEN
        RAISE EXCEPTION 'Redemption order or provider reference is invalid';
    END IF;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Redemption order does not exist';
    END IF;

    SELECT * INTO v_gift
    FROM public.digital_gifts
    WHERE id = v_order.gift_id
    FOR UPDATE;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF v_order.status = 'fulfilled' THEN
        RETURN pg_catalog.jsonb_build_object(
            'order_id', v_order.id,
            'status', v_order.status,
            'ledger_entry_id', v_order.ledger_entry_id,
            'replayed', TRUE
        );
    END IF;

    IF v_order.status NOT IN ('pending','processing') THEN
        RAISE EXCEPTION 'Redemption order cannot be fulfilled from its current status';
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE gift_id = v_order.gift_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_account.reserved_balance_minor < v_order.amount_minor
       OR v_account.balance_minor < v_order.amount_minor
    THEN
        RAISE EXCEPTION 'Reserved gift value is inconsistent; fulfilment is blocked';
    END IF;

    UPDATE public.gift_value_accounts
    SET reserved_balance_minor = reserved_balance_minor - v_order.amount_minor,
        updated_at = v_now
    WHERE id = v_account.id;

    v_entry := public.post_gift_value_ledger_entry(
        v_account.id,
        v_order.gift_id,
        'redemption',
        'debit',
        v_order.amount_minor,
        'gift-redemption-fulfill:' || v_order.id::TEXT,
        'gift_redemption_order',
        v_order.id,
        'Gift redemption order fulfilled.',
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'option_code', v_order.option_code_snapshot,
            'redemption_type', v_order.redemption_type_snapshot
        ),
        NULL
    );

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE id = v_account.id;

    UPDATE public.gift_redemption_orders
    SET status = 'fulfilled',
        ledger_entry_id = v_entry.id,
        provider_reference = p_provider_reference,
        fulfilled_at = v_now,
        updated_at = v_now
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    IF v_account.balance_minor = 0 AND v_account.reserved_balance_minor = 0
       AND v_gift.status IN ('opened','partially_redeemed')
    THEN
        UPDATE public.digital_gifts
        SET status = 'redeemed',
            updated_at = v_now
        WHERE id = v_gift.id;
    ELSIF v_gift.status = 'opened' THEN
        UPDATE public.digital_gifts
        SET status = 'partially_redeemed',
            updated_at = v_now
        WHERE id = v_gift.id;
    END IF;

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, event_visibility, event_source,
        description, metadata
    )
    VALUES (
        v_order.gift_id, 'gift_redemption_fulfilled', 'system',
        'sender_and_recipient', 'edge_function',
        'A recipient gift redemption order was fulfilled.',
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'ledger_entry_id', v_entry.id,
            'amount_minor', v_order.amount_minor::TEXT
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'order_id', v_order.id,
        'status', v_order.status,
        'ledger_entry_id', v_entry.id,
        'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
        'replayed', FALSE
    );
END;
$function$;


-- ------------------------------------------------------------
-- 7. RELEASE A FAILED OR CANCELLED REDEMPTION RESERVATION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.release_gift_redemption_order(
    p_order_id UUID,
    p_target_status TEXT,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_order public.gift_redemption_orders%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_order_id IS NULL
       OR p_target_status IS NULL
       OR p_target_status NOT IN ('failed','cancelled')
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 500
    THEN
        RAISE EXCEPTION 'Redemption release request is invalid';
    END IF;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Redemption order does not exist';
    END IF;

    SELECT * INTO v_gift
    FROM public.digital_gifts
    WHERE id = v_order.gift_id
    FOR UPDATE;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF v_order.status = p_target_status THEN
        SELECT * INTO v_account
        FROM public.gift_value_accounts
        WHERE gift_id = v_order.gift_id;
        RETURN pg_catalog.jsonb_build_object(
            'order_id', v_order.id,
            'status', v_order.status,
            'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
            'replayed', TRUE
        );
    END IF;

    IF v_order.status NOT IN ('pending','processing') THEN
        RAISE EXCEPTION 'Redemption order cannot be released from its current status';
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE gift_id = v_order.gift_id
    FOR UPDATE;

    IF NOT FOUND OR v_account.reserved_balance_minor < v_order.amount_minor THEN
        RAISE EXCEPTION 'Redemption reservation is inconsistent; release is blocked';
    END IF;

    UPDATE public.gift_value_accounts
    SET reserved_balance_minor = reserved_balance_minor - v_order.amount_minor,
        updated_at = v_now
    WHERE id = v_account.id
    RETURNING * INTO v_account;

    UPDATE public.digital_gifts
    SET remaining_value_minor = v_account.balance_minor - v_account.reserved_balance_minor,
        updated_at = v_now
    WHERE id = v_order.gift_id;

    UPDATE public.gift_redemption_orders
    SET status = p_target_status,
        failure_reason = p_reason,
        failed_at = CASE WHEN p_target_status = 'failed' THEN v_now ELSE failed_at END,
        cancelled_at = CASE WHEN p_target_status = 'cancelled' THEN v_now ELSE cancelled_at END,
        updated_at = v_now
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, event_visibility, event_source,
        description, metadata
    )
    VALUES (
        v_order.gift_id,
        CASE WHEN p_target_status = 'failed' THEN 'gift_redemption_failed' ELSE 'gift_redemption_cancelled' END,
        'system',
        'sender_and_recipient',
        'edge_function',
        CASE WHEN p_target_status = 'failed' THEN 'A gift redemption request failed and its reserved value was released.'
             ELSE 'A gift redemption request was cancelled and its reserved value was released.' END,
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'amount_minor', v_order.amount_minor::TEXT,
            'reason', p_reason
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'order_id', v_order.id,
        'status', v_order.status,
        'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
        'replayed', FALSE
    );
END;
$function$;


-- ------------------------------------------------------------
-- 8. CLIENT ACCESS AND SERVICE-ROLE BOUNDARIES
-- ------------------------------------------------------------

ALTER TABLE public.gift_redemption_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_redemption_orders ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.gift_redemption_options
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.gift_redemption_orders
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.gift_redemption_options TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gift_redemption_orders TO service_role;

REVOKE ALL ON FUNCTION public.reserve_gift_redemption_order(UUID,TEXT,UUID,BIGINT,JSONB,TEXT,UUID)
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT)
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_gift_redemption_order(UUID,TEXT,TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_gift_redemption_order(UUID,TEXT,UUID,BIGINT,JSONB,TEXT,UUID)
TO service_role;
GRANT EXECUTE ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT)
TO service_role;
GRANT EXECUTE ON FUNCTION public.release_gift_redemption_order(UUID,TEXT,TEXT)
TO service_role;

DO $verification$
BEGIN
    IF pg_catalog.has_function_privilege('anon','public.reserve_gift_redemption_order(uuid,text,uuid,bigint,jsonb,text,uuid)','EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated','public.reserve_gift_redemption_order(uuid,text,uuid,bigint,jsonb,text,uuid)','EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role','public.reserve_gift_redemption_order(uuid,text,uuid,bigint,jsonb,text,uuid)','EXECUTE')
       OR pg_catalog.has_function_privilege('anon','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
       OR pg_catalog.has_function_privilege('anon','public.release_gift_redemption_order(uuid,text,text)','EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated','public.release_gift_redemption_order(uuid,text,text)','EXECUTE')
    THEN
        RAISE EXCEPTION 'Migration 046 verification failed: gift redemption order permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.reserve_gift_redemption_order(UUID,TEXT,UUID,BIGINT,JSONB,TEXT,UUID) IS
'Reserves a portion of an opened gift value balance for an enabled redemption option. Does not post a financial ledger debit.';

COMMENT ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT) IS
'Confirms trusted fulfilment, releases the reservation and atomically debits the gift ledger.';

COMMENT ON FUNCTION public.release_gift_redemption_order(UUID,TEXT,TEXT) IS
'Marks a pending/processing redemption failed or cancelled and releases its reserved gift value without a ledger debit.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 046
-- ============================================================
