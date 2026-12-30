-- Regression: unpaid gift and Surprise drafts are preparatory records,
-- not paid transactions. Launch state must still fence checkout/payment entry.

DO $draft_boundary$
DECLARE
  v_definition TEXT;
  v_trigger_count INTEGER;
BEGIN
  IF (
    SELECT count(*)
    FROM private.service_launch_config
    WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
      AND launch_state = 'disabled'
  ) <> 2 THEN
    RAISE EXCEPTION 'The regression fixture expects both customer services to remain disabled.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'private.enforce_service_launch_for_new_transaction()'::pg_catalog.regprocedure
  )
  INTO v_definition;

  IF v_definition NOT LIKE '%NEW.status = ''draft''%'
     OR v_definition NOT LIKE '%NEW.order_status = ''draft''%'
     OR v_definition NOT LIKE '%private.require_service_launch_enabled(v_service_code)%' THEN
    RAISE EXCEPTION 'Draft creation is not separated from paid transaction launch enforcement.';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_trigger_count
    FROM pg_catalog.pg_trigger AS trigger_row
    JOIN pg_catalog.pg_class AS table_row ON table_row.oid = trigger_row.tgrelid
    JOIN pg_catalog.pg_namespace AS namespace_row ON namespace_row.oid = table_row.relnamespace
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
    RAISE EXCEPTION 'Expected all four launch guards to remain installed; found %.', v_trigger_count;
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon', 'private.require_service_launch_enabled(text)', 'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated', 'private.require_service_launch_enabled(text)', 'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'service_role', 'private.require_service_launch_enabled(text)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Launch guard helper execution privilege boundary changed.';
  END IF;

  RAISE NOTICE 'Draft creation is permitted while payment/issuance/checkout remains launch-gated.';
END;
$draft_boundary$;
