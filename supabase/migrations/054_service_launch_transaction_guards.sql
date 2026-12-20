-- ============================================================
-- REWARIO
-- MIGRATION 054
-- TRANSACTION-BOUNDARY ENFORCEMENT FOR SERVICE LAUNCH STATES
-- ============================================================
-- New customer-facing transactions must acquire a shared lock on the
-- authoritative service row. Admin state changes take an UPDATE lock,
-- so pause/disable and new transaction creation are serialized.
-- Existing gifts, paid orders, callbacks, fulfilment, refunds, support
-- and tracking remain serviceable because this migration guards INSERT
-- and first checkout initialization only; it does not block lifecycle
-- updates or provider settlement callbacks.

CREATE OR REPLACE FUNCTION private.require_service_launch_enabled(
    p_service_code TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_launch_state TEXT;
BEGIN
    SELECT config.launch_state
      INTO v_launch_state
      FROM private.service_launch_config AS config
     WHERE config.service_code = p_service_code
     FOR SHARE;

    IF NOT FOUND OR v_launch_state IS DISTINCT FROM 'enabled' THEN
        RAISE EXCEPTION 'This Rewario service is not accepting new transactions.'
            USING ERRCODE = '55000';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.require_service_launch_enabled(TEXT)
FROM PUBLIC, anon, authenticated, service_role;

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
        v_service_code := 'digital_gift_cards';

    ELSIF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'surprise_orders' THEN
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

DROP TRIGGER IF EXISTS enforce_digital_gift_launch_on_insert
    ON public.digital_gifts;
CREATE TRIGGER enforce_digital_gift_launch_on_insert
BEFORE INSERT ON public.digital_gifts
FOR EACH ROW
EXECUTE FUNCTION private.enforce_service_launch_for_new_transaction();

DROP TRIGGER IF EXISTS enforce_surprise_launch_on_insert
    ON public.surprise_orders;
CREATE TRIGGER enforce_surprise_launch_on_insert
BEFORE INSERT ON public.surprise_orders
FOR EACH ROW
EXECUTE FUNCTION private.enforce_service_launch_for_new_transaction();

DROP TRIGGER IF EXISTS enforce_service_launch_on_payment_insert
    ON public.payment_transactions;
CREATE TRIGGER enforce_service_launch_on_payment_insert
BEFORE INSERT ON public.payment_transactions
FOR EACH ROW
WHEN (NEW.payment_purpose IN ('gift_purchase', 'surprise_purchase'))
EXECUTE FUNCTION private.enforce_service_launch_for_new_transaction();

DROP TRIGGER IF EXISTS enforce_service_launch_on_checkout_claim
    ON private.payment_checkout_initializations;
CREATE TRIGGER enforce_service_launch_on_checkout_claim
BEFORE INSERT OR UPDATE OF initialization_status
ON private.payment_checkout_initializations
FOR EACH ROW
EXECUTE FUNCTION private.enforce_service_launch_for_new_transaction();

COMMENT ON FUNCTION private.require_service_launch_enabled(TEXT) IS
'Locks and verifies the authoritative service launch row for the duration of a new customer transaction.';

COMMENT ON FUNCTION private.enforce_service_launch_for_new_transaction() IS
'Fail-closed trigger guard for new Digital Gift Card and Rewario Surprises transactions and first provider checkout initialization. Existing lifecycle operations are not blocked.';

DO $verification$
DECLARE
    v_trigger_count INTEGER;
BEGIN
    SELECT pg_catalog.count(*)
      INTO v_trigger_count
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

    IF v_trigger_count <> 4 THEN
        RAISE EXCEPTION 'Migration 054 verification failed: expected four service launch transaction guards, found %.', v_trigger_count;
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_proc AS procedure_row
          JOIN pg_catalog.pg_namespace AS namespace_row
            ON namespace_row.oid = procedure_row.pronamespace
         WHERE namespace_row.nspname = 'private'
           AND procedure_row.proname = 'require_service_launch_enabled'
           AND procedure_row.prosecdef = TRUE
           AND pg_catalog.array_to_string(procedure_row.proconfig, ',') LIKE '%search_path=""%'
    ) THEN
        RAISE EXCEPTION 'Migration 054 verification failed: secure launch guard helper is missing.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon', 'private.require_service_launch_enabled(text)', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated', 'private.require_service_launch_enabled(text)', 'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'service_role', 'private.require_service_launch_enabled(text)', 'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 054 verification failed: launch guard helper is directly executable by API roles.';
    END IF;
END;
$verification$;
