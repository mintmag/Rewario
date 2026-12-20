-- REWARIO
-- STAGE 9.5.99
-- ATOMIC DIGITAL GIFT PAYMENT RESERVATION
--
-- The gift row is the serialization boundary. A single transaction
-- creates/reuses one canonical payment and links it to the gift.

BEGIN;

CREATE OR REPLACE FUNCTION public.reserve_digital_gift_payment(
    p_user_id UUID,
    p_gift_id UUID,
    p_provider_config_id UUID,
    p_payment_method TEXT,
    p_idempotency_key TEXT,
    p_customer_email TEXT
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_payment public.payment_transactions%ROWTYPE;
    v_config public.payment_provider_configs%ROWTYPE;
    v_provider public.payment_providers%ROWTYPE;
    v_reference TEXT;
BEGIN
    IF p_user_id IS NULL OR p_gift_id IS NULL
       OR p_payment_method IS NULL
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0
       OR pg_catalog.length(p_idempotency_key) > 200
       OR p_customer_email IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_customer_email)) = 0
    THEN
        RAISE EXCEPTION 'Invalid gift payment reservation parameters';
    END IF;

    IF p_payment_method NOT IN ('card','bank_transfer','bank_account','ussd','mobile_money','wallet','other') THEN
        RAISE EXCEPTION 'Unsupported gift payment method';
    END IF;

    SELECT g.*
      INTO v_gift
      FROM public.digital_gifts AS g
     WHERE g.id = p_gift_id
       AND g.sender_user_id = p_user_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift draft was not found';
    END IF;

    IF v_gift.currency_code <> 'NGN'
       OR v_gift.currency_exponent <> 2
       OR v_gift.original_value_minor <= 0
       OR v_gift.status NOT IN ('draft','payment_pending')
    THEN
        RAISE EXCEPTION 'Gift is not eligible for payment reservation';
    END IF;

    -- The locked gift row serializes different idempotency keys too.
    IF v_gift.payment_transaction_id IS NOT NULL THEN
        SELECT p.*
          INTO v_payment
          FROM public.payment_transactions AS p
         WHERE p.id = v_gift.payment_transaction_id
         FOR UPDATE;
    ELSE
        SELECT p.*
          INTO v_payment
          FROM public.payment_transactions AS p
         WHERE p.user_id = p_user_id
           AND p.related_entity_type = 'gift'
           AND p.related_entity_id = p_gift_id
           AND p.payment_purpose = 'gift_purchase'
           AND p.status IN ('created','pending','processing')
         ORDER BY p.created_at DESC
         LIMIT 1
         FOR UPDATE;
    END IF;

    IF FOUND THEN
        -- Validate ownership and immutable payment identity before any repair.
        IF v_payment.user_id <> p_user_id
           OR v_payment.related_entity_type <> 'gift'
           OR v_payment.related_entity_id <> p_gift_id
           OR v_payment.payment_purpose <> 'gift_purchase'
           OR v_payment.amount_minor <> v_gift.original_value_minor
           OR v_payment.currency_code <> 'NGN'
           OR v_payment.currency_exponent <> 2
           OR v_payment.payment_method <> p_payment_method
           OR v_payment.provider_id IS NULL
           OR v_payment.provider_config_id IS NULL
           OR v_payment.status NOT IN ('created','pending','processing')
        THEN
            RAISE EXCEPTION 'An incompatible payment is already associated with this gift';
        END IF;

        -- Repair only the validated payment's missing legacy reference.
        IF v_payment.provider_reference IS NULL THEN
            UPDATE public.payment_transactions
               SET provider_reference = v_payment.merchant_reference
             WHERE id = v_payment.id
               AND provider_reference IS NULL
            RETURNING * INTO v_payment;
        END IF;

        IF v_payment.provider_reference IS DISTINCT FROM v_payment.merchant_reference THEN
            RAISE EXCEPTION 'The original payment reference is inconsistent';
        END IF;

        IF v_gift.payment_transaction_id IS NULL THEN
            UPDATE public.digital_gifts
               SET payment_transaction_id = v_payment.id,
                   status = 'payment_pending'
             WHERE id = p_gift_id
               AND sender_user_id = p_user_id
               AND payment_transaction_id IS NULL
               AND status IN ('draft','payment_pending');
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Gift payment link could not be recovered';
            END IF;
        END IF;

        RETURN v_payment;
    END IF;

    IF v_gift.payment_transaction_id IS NOT NULL THEN
        RAISE EXCEPTION 'The linked gift payment could not be verified';
    END IF;

    IF p_provider_config_id IS NULL THEN
        RAISE EXCEPTION 'A provider configuration is required for a new payment';
    END IF;

    SELECT pc.*
      INTO v_config
      FROM public.payment_provider_configs AS pc
     WHERE pc.id = p_provider_config_id
       AND pc.country_id = v_gift.country_id
       AND pc.currency_code = v_gift.currency_code
       AND pc.payment_method = p_payment_method
       AND pc.is_enabled = TRUE
       AND pc.maintenance_mode = FALSE
     FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected payment configuration is unavailable or incompatible';
    END IF;

    IF v_config.minimum_amount_minor IS NOT NULL
       AND v_gift.original_value_minor < v_config.minimum_amount_minor THEN
        RAISE EXCEPTION 'Gift amount is below the provider minimum';
    END IF;

    IF v_config.maximum_amount_minor IS NOT NULL
       AND v_gift.original_value_minor > v_config.maximum_amount_minor THEN
        RAISE EXCEPTION 'Gift amount exceeds the provider maximum';
    END IF;

    SELECT pp.*
      INTO v_provider
      FROM public.payment_providers AS pp
     WHERE pp.id = v_config.provider_id
       AND pp.is_active = TRUE
       AND pp.maintenance_mode = FALSE
       AND pp.supports_collections = TRUE
     FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected payment provider is unavailable';
    END IF;

    v_reference := 'RWG-' ||
        pg_catalog.upper(pg_catalog.substr(
            pg_catalog.replace(gen_random_uuid()::text, '-', ''), 1, 24
        ));

    INSERT INTO public.payment_transactions (
        user_id, country_id, provider_id, provider_config_id,
        currency_code, currency_exponent, amount_minor,
        payment_method, payment_purpose, status,
        merchant_reference, provider_reference, idempotency_key,
        related_entity_type, related_entity_id, customer_email
    ) VALUES (
        p_user_id, v_gift.country_id, v_provider.id, v_config.id,
        'NGN', 2, v_gift.original_value_minor,
        p_payment_method, 'gift_purchase', 'created',
        v_reference, v_reference, p_idempotency_key,
        'gift', v_gift.id, pg_catalog.lower(pg_catalog.btrim(p_customer_email))
    )
    RETURNING * INTO v_payment;

    UPDATE public.digital_gifts
       SET payment_transaction_id = v_payment.id,
           status = 'payment_pending'
     WHERE id = p_gift_id
       AND sender_user_id = p_user_id
       AND payment_transaction_id IS NULL
       AND status IN ('draft','payment_pending');

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift could not be linked to its reserved payment';
    END IF;

    RETURN v_payment;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_digital_gift_payment(
    UUID, UUID, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.reserve_digital_gift_payment(
    UUID, UUID, UUID, TEXT, TEXT, TEXT
) TO service_role;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_proc AS p
          JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname = 'reserve_digital_gift_payment'
           AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
               'p_user_id uuid, p_gift_id uuid, p_provider_config_id uuid, p_payment_method text, p_idempotency_key text, p_customer_email text'
    ) THEN
        RAISE EXCEPTION 'Atomic gift payment reservation function was not installed';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Untrusted roles can execute gift payment reservation';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'service_role cannot execute gift payment reservation';
    END IF;
END;
$$;

COMMIT;
