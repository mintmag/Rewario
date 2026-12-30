-- Rewario: allow unpaid drafts while preserving transaction launch gates.
-- A draft is preparation, not a paid or issued customer transaction.
-- Digital Gift Cards and Rewario Surprises remain disabled until explicitly
-- enabled by the Super Admin. Payment transaction creation and first checkout
-- initialization continue to require the authoritative enabled launch state.

BEGIN;

CREATE OR REPLACE FUNCTION private.enforce_service_launch_for_new_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_service_code TEXT;
BEGIN
    IF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'digital_gifts' THEN
        -- Customers may save an unpaid draft before the service is launched.
        -- Issuance/funding remains fenced at payment and activation boundaries.
        IF NEW.status = 'draft' THEN
            RETURN NEW;
        END IF;
        v_service_code := 'digital_gift_cards';

    ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'surprise_orders' THEN
        -- Customers may prepare a physical card/order draft before launch.
        -- A payable/accepted order is still blocked while Surprises is disabled.
        IF NEW.order_status = 'draft' THEN
            RETURN NEW;
        END IF;
        v_service_code := 'rewario_surprises';

    ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'payment_transactions' THEN
        IF NEW.payment_purpose = 'gift_purchase' THEN
            v_service_code := 'digital_gift_cards';
        ELSIF NEW.payment_purpose = 'surprise_purchase' THEN
            v_service_code := 'rewario_surprises';
        ELSE
            RETURN NEW;
        END IF;

    ELSIF TG_TABLE_SCHEMA = 'private'
       AND TG_TABLE_NAME = 'payment_checkout_initializations' THEN
        IF TG_OP = 'INSERT' THEN
            IF NEW.initialization_status <> 'not_started' THEN
                RETURN NEW;
            END IF;
        ELSIF TG_OP = 'UPDATE' THEN
            IF OLD.initialization_status <> 'not_started'
               OR NEW.initialization_status <> 'initializing' THEN
                RETURN NEW;
            END IF;
        END IF;
        v_service_code := 'digital_gift_cards';

    ELSE
        RAISE EXCEPTION 'Unexpected service launch trigger target.'
            USING ERRCODE = '55000';
    END IF;

    PERFORM private.require_service_launch_enabled(v_service_code);
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_service_launch_for_new_transaction()
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.enforce_service_launch_for_new_transaction() IS
'Allows unpaid digital gift and Surprises drafts to be saved while fail-closed launch checks remain on paid/issued gift rows, accepted Surprise orders, payment transaction creation and first provider checkout initialization.';

DO $verification$
DECLARE
    v_definition TEXT;
    v_guard_count INTEGER;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(
        'private.enforce_service_launch_for_new_transaction()'::pg_catalog.regprocedure
    )
    INTO v_definition;

    IF v_definition NOT LIKE '%NEW.status = ''draft''%'
       OR v_definition NOT LIKE '%NEW.order_status = ''draft''%'
       OR v_definition NOT LIKE '%private.require_service_launch_enabled(v_service_code)%'
    THEN
        RAISE EXCEPTION 'Draft/transaction launch boundary verification failed.';
    END IF;

    SELECT pg_catalog.count(*)
      INTO v_guard_count
      FROM pg_catalog.pg_trigger AS trigger_row
      JOIN pg_catalog.pg_class AS table_row
        ON table_row.oid = trigger_row.tgrelid
      JOIN pg_catalog.pg_namespace AS namespace_row
        ON namespace_row.oid = table_row.relnamespace
     WHERE NOT trigger_row.tgisinternal
       AND (
         (namespace_row.nspname = 'public'
          AND table_row.relname IN ('digital_gifts', 'surprise_orders', 'payment_transactions')
          AND trigger_row.tgname IN (
            'enforce_digital_gift_launch_on_insert',
            'enforce_surprise_launch_on_insert',
            'enforce_service_launch_on_payment_insert'
          ))
         OR
         (namespace_row.nspname = 'private'
          AND table_row.relname = 'payment_checkout_initializations'
          AND trigger_row.tgname = 'enforce_service_launch_on_checkout_claim')
       );

    IF v_guard_count <> 4 THEN
        RAISE EXCEPTION 'Expected all four service launch guards to remain installed; found %.', v_guard_count;
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon', 'private.enforce_service_launch_for_new_transaction()', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated', 'private.enforce_service_launch_for_new_transaction()', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'service_role', 'private.enforce_service_launch_for_new_transaction()', 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Service launch trigger function must not be directly executable by API roles.';
    END IF;
END;
$verification$;

COMMIT;
