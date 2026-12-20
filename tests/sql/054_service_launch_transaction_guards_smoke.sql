-- Stage 9.5.109: transaction-boundary service launch enforcement.
-- Runs only against the disposable local Supabase database in CI.

DO $test$
DECLARE
    v_user UUID := gen_random_uuid();
    v_country UUID;
    v_gift UUID;
    v_payment UUID;
    v_order UUID;
    v_reference TEXT := 'RWG-LAUNCH-' || replace(gen_random_uuid()::text, '-', '');
    v_order_reference TEXT := 'RWS-LAUNCH-' || replace(gen_random_uuid()::text, '-', '');
BEGIN
    UPDATE private.service_launch_config
       SET launch_state = 'disabled'
     WHERE service_code IN ('digital_gift_cards', 'rewario_surprises');

    INSERT INTO auth.users (
        id, aud, role, email, encrypted_password,
        email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
        created_at, updated_at
    ) VALUES (
        v_user, 'authenticated', 'authenticated',
        'launch-guard-' || replace(v_user::text, '-', '') || '@example.test',
        '', pg_catalog.now(), '{}'::jsonb, '{}'::jsonb,
        pg_catalog.now(), pg_catalog.now()
    );

    SELECT id INTO v_country FROM public.countries WHERE iso2 = 'NG';
    IF v_country IS NULL THEN
        RAISE EXCEPTION 'Nigeria country fixture is missing.';
    END IF;

    -- A disabled service rejects direct draft insertion, not merely the
    -- customer-facing Edge Function route.
    BEGIN
        INSERT INTO public.digital_gifts (
            sender_user_id, country_id, currency_code, currency_exponent,
            gift_reference, original_value_minor, remaining_value_minor,
            reveal_pin_hash, redemption_secret_hash, sender_message, status
        ) VALUES (
            v_user, v_country, 'NGN', 2, v_reference,
            50000, 0, pg_catalog.repeat('a', 64), pg_catalog.repeat('b', 64),
            'Launch guard test gift', 'draft'
        );
        RAISE EXCEPTION 'Disabled Digital Gift Cards accepted a new gift draft.';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        NULL;
    END;

    UPDATE private.service_launch_config
       SET launch_state = 'enabled'
     WHERE service_code = 'digital_gift_cards';

    INSERT INTO public.digital_gifts (
        sender_user_id, country_id, currency_code, currency_exponent,
        gift_reference, original_value_minor, remaining_value_minor,
        reveal_pin_hash, redemption_secret_hash, sender_message, status
    ) VALUES (
        v_user, v_country, 'NGN', 2, v_reference,
        50000, 0, pg_catalog.repeat('a', 64), pg_catalog.repeat('b', 64),
        'Launch guard test gift', 'draft'
    ) RETURNING id INTO v_gift;

    -- New payment reservations are independently fenced even if a draft
    -- already exists from before a service pause.
    INSERT INTO public.payment_transactions (
        user_id, country_id, currency_code, currency_exponent,
        amount_minor, payment_method, payment_purpose, status,
        merchant_reference, idempotency_key, related_entity_type, related_entity_id
    ) VALUES (
        v_user, v_country, 'NGN', 2, 50000, 'card', 'gift_purchase', 'created',
        v_reference, 'launch-guard-payment-' || replace(v_user::text, '-', ''),
        'gift', v_gift
    ) RETURNING id INTO v_payment;

    UPDATE private.service_launch_config
       SET launch_state = 'paused'
     WHERE service_code = 'digital_gift_cards';

    -- Existing gift records remain serviceable while new payment/checkout
    -- entry points are blocked.
    UPDATE public.digital_gifts
       SET sender_message = 'Existing gift remains accessible during pause.'
     WHERE id = v_gift;

    IF NOT EXISTS (
        SELECT 1 FROM public.digital_gifts
        WHERE id = v_gift
          AND sender_message = 'Existing gift remains accessible during pause.'
    ) THEN
        RAISE EXCEPTION 'Pausing a service blocked access to an existing gift.';
    END IF;

    BEGIN
        INSERT INTO public.payment_transactions (
            user_id, country_id, currency_code, currency_exponent,
            amount_minor, payment_method, payment_purpose, status,
            merchant_reference, idempotency_key, related_entity_type, related_entity_id
        ) VALUES (
            v_user, v_country, 'NGN', 2, 50000, 'card', 'gift_purchase', 'created',
            v_reference || '-BLOCKED', 'launch-guard-blocked-payment-' || replace(v_user::text, '-', ''),
            'gift', v_gift
        );
        RAISE EXCEPTION 'Paused Digital Gift Cards accepted a new payment reservation.';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        NULL;
    END;

    -- A new checkout initialization is blocked after pause, even when the
    -- payment reservation itself was created before the pause.
    BEGIN
        INSERT INTO private.payment_checkout_initializations (
            payment_id, provider_code, provider_reference
        ) VALUES (v_payment, 'paystack', 'RWG-PAUSED-CHECKOUT-001');
        RAISE EXCEPTION 'Paused Digital Gift Cards accepted a new checkout initialization.';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        NULL;
    END;

    UPDATE private.service_launch_config
       SET launch_state = 'enabled'
     WHERE service_code = 'digital_gift_cards';

    INSERT INTO private.payment_checkout_initializations (
        payment_id, provider_code, provider_reference
    ) VALUES (v_payment, 'paystack', 'RWG-ENABLED-CHECKOUT-001');

    UPDATE private.service_launch_config
       SET launch_state = 'paused'
     WHERE service_code = 'digital_gift_cards';

    BEGIN
        UPDATE private.payment_checkout_initializations
           SET initialization_status = 'initializing',
               claim_token = gen_random_uuid(),
               lease_expires_at = pg_catalog.now() + interval '90 seconds'
         WHERE payment_id = v_payment;
        RAISE EXCEPTION 'Paused Digital Gift Cards accepted a first checkout claim.';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        NULL;
    END;

    -- Surprise orders of every product/card combination share the same
    -- table boundary, so no order type can bypass the launch state.
    BEGIN
        INSERT INTO public.surprise_orders (
            order_reference, sender_user_id, order_type, order_status, payment_status,
            recipient_name, recipient_phone, delivery_address,
            includes_physical_card, idempotency_key
        ) VALUES (
            v_order_reference, v_user, 'card_only', 'draft', 'unpaid',
            'Launch Test Recipient', '+234800000001', 'Test delivery address',
            TRUE, 'launch-guard-order-' || replace(v_user::text, '-', '')
        );
        RAISE EXCEPTION 'Disabled Rewario Surprises accepted a new order draft.';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        NULL;
    END;

    UPDATE private.service_launch_config
       SET launch_state = 'enabled'
     WHERE service_code = 'rewario_surprises';

    INSERT INTO public.surprise_orders (
        order_reference, sender_user_id, order_type, order_status, payment_status,
        recipient_name, recipient_phone, delivery_address,
        includes_physical_card, idempotency_key
    ) VALUES (
        v_order_reference, v_user, 'card_only', 'draft', 'unpaid',
        'Launch Test Recipient', '+234800000001', 'Test delivery address',
        TRUE, 'launch-guard-order-' || replace(v_user::text, '-', '')
    ) RETURNING id INTO v_order;

    UPDATE private.service_launch_config
       SET launch_state = 'paused'
     WHERE service_code = 'rewario_surprises';

    -- Existing orders remain editable by trusted lifecycle workflows.
    UPDATE public.surprise_orders
       SET internal_admin_notes = 'Existing order remains serviceable during pause.'
     WHERE id = v_order;

    IF NOT EXISTS (
        SELECT 1 FROM public.surprise_orders
        WHERE id = v_order
          AND internal_admin_notes = 'Existing order remains serviceable during pause.'
    ) THEN
        RAISE EXCEPTION 'Pausing Rewario Surprises blocked an existing order lifecycle update.';
    END IF;

    -- Reset disposable CI state. Production launch readiness remains false
    -- until a later verified migration promotes it.
    UPDATE private.service_launch_config
       SET launch_state = 'disabled'
     WHERE service_code IN ('digital_gift_cards', 'rewario_surprises');

    DELETE FROM private.payment_checkout_initializations WHERE payment_id = v_payment;
    DELETE FROM public.payment_transactions WHERE id = v_payment;
    DELETE FROM public.surprise_orders WHERE id = v_order;
    DELETE FROM public.digital_gifts WHERE id = v_gift;
    DELETE FROM auth.users WHERE id = v_user;
END;
$test$;
