-- Isolated PostgreSQL contract fixture for migration 030.
-- This deliberately models only the table/function contracts consumed by
-- migration 030; it is not a replacement for the full Supabase migrations.

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA auth;
CREATE SCHEMA private;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT USAGE ON SCHEMA private TO service_role;

CREATE TABLE auth.users (
    id UUID PRIMARY KEY
);

CREATE TABLE public.payment_providers (
    id UUID PRIMARY KEY,
    provider_code TEXT NOT NULL UNIQUE
);

CREATE TABLE public.payment_transactions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id),
    provider_id UUID NOT NULL REFERENCES public.payment_providers(id),
    payment_purpose TEXT NOT NULL,
    related_entity_type TEXT,
    related_entity_id UUID,
    merchant_reference TEXT NOT NULL,
    provider_reference TEXT,
    amount_minor BIGINT NOT NULL,
    currency_code CHAR(3) NOT NULL,
    currency_exponent SMALLINT NOT NULL,
    customer_email TEXT,
    status TEXT NOT NULL
);

CREATE TABLE public.digital_gifts (
    id UUID PRIMARY KEY,
    sender_user_id UUID NOT NULL REFERENCES auth.users(id),
    original_value_minor BIGINT NOT NULL,
    remaining_value_minor BIGINT NOT NULL DEFAULT 0,
    currency_code CHAR(3) NOT NULL,
    currency_exponent SMALLINT NOT NULL,
    payment_transaction_id UUID,
    status TEXT NOT NULL
);

CREATE TABLE public.gift_value_accounts (
    id UUID PRIMARY KEY,
    gift_id UUID NOT NULL UNIQUE REFERENCES public.digital_gifts(id),
    currency_code CHAR(3) NOT NULL,
    balance_minor BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL
);

CREATE TABLE public.gift_value_ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL,
    gift_id UUID NOT NULL,
    amount_minor BIGINT NOT NULL,
    entry_type TEXT NOT NULL,
    direction TEXT NOT NULL,
    balance_after_minor BIGINT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE
);

CREATE TABLE public.payment_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID NOT NULL,
    provider_id UUID NOT NULL,
    event_type TEXT NOT NULL,
    event_source TEXT NOT NULL,
    idempotency_key TEXT UNIQUE,
    processing_status TEXT NOT NULL,
    payload_summary JSONB NOT NULL DEFAULT '{}'::JSONB,
    processed_at TIMESTAMPTZ
);

CREATE FUNCTION public.post_gift_value_ledger_entry(
    p_account_id UUID,
    p_gift_id UUID,
    p_entry_type TEXT,
    p_direction TEXT,
    p_amount_minor BIGINT,
    p_idempotency_key TEXT,
    p_reference_type TEXT,
    p_reference_id UUID,
    p_description TEXT,
    p_metadata JSONB,
    p_created_by UUID
)
RETURNS public.gift_value_ledger_entries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_account public.gift_value_accounts%ROWTYPE;
    v_entry public.gift_value_ledger_entries%ROWTYPE;
    v_balance BIGINT;
BEGIN
    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE id = p_account_id AND gift_id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND OR v_account.status <> 'active' THEN
        RAISE EXCEPTION 'Gift value account is not active.';
    END IF;

    IF p_direction <> 'credit' OR p_entry_type <> 'issuance' THEN
        RAISE EXCEPTION 'Fixture only supports issuance credits.';
    END IF;

    v_balance := v_account.balance_minor + p_amount_minor;

    UPDATE public.gift_value_accounts
    SET balance_minor = v_balance
    WHERE id = p_account_id;

    UPDATE public.digital_gifts
    SET remaining_value_minor = v_balance
    WHERE id = p_gift_id;

    INSERT INTO public.gift_value_ledger_entries (
        account_id, gift_id, amount_minor, entry_type, direction,
        balance_after_minor, idempotency_key
    )
    VALUES (
        p_account_id, p_gift_id, p_amount_minor, p_entry_type, p_direction,
        v_balance, p_idempotency_key
    )
    RETURNING * INTO v_entry;

    RETURN v_entry;
END;
$function$;

CREATE FUNCTION private.fixture_payment_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    IF OLD.status = 'pending' AND NEW.status = 'succeeded' THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Invalid fixture payment status transition.';
END;
$function$;

CREATE TRIGGER fixture_payment_status_transition
BEFORE UPDATE OF status ON public.payment_transactions
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private.fixture_payment_status_transition();

CREATE FUNCTION private.fixture_event_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    IF (OLD.processing_status = 'recorded' AND NEW.processing_status = 'processing')
       OR (OLD.processing_status = 'processing' AND NEW.processing_status = 'processed') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Invalid fixture event status transition.';
END;
$function$;

CREATE TRIGGER fixture_event_status_transition
BEFORE UPDATE OF processing_status ON public.payment_events
FOR EACH ROW
WHEN (OLD.processing_status IS DISTINCT FROM NEW.processing_status)
EXECUTE FUNCTION private.fixture_event_status_transition();
