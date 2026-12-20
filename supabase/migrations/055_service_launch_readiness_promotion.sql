-- ============================================================
-- REWARIO
-- MIGRATION 055
-- PROMOTE VERIFIED SERVICE TRANSACTION-ENTRY READINESS
-- ============================================================
-- Migration 054 installed database-level guards and its isolated
-- PostgreSQL regression suite passed on the development branch.
-- This forward-only migration records that verified enforcement version.
-- Both customer-facing services remain disabled until an administrator
-- separately authorises a launch-state change.

DO $precondition$
DECLARE
    v_guard_count INTEGER;
BEGIN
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
          AND table_row.relname = 'digital_gifts'
          AND trigger_row.tgname = 'enforce_digital_gift_launch_on_insert')
         OR
         (namespace_row.nspname = 'public'
          AND table_row.relname = 'surprise_orders'
          AND trigger_row.tgname = 'enforce_surprise_launch_on_insert')
         OR
         (namespace_row.nspname = 'public'
          AND table_row.relname = 'payment_transactions'
          AND trigger_row.tgname = 'enforce_service_launch_on_payment_insert')
         OR
         (namespace_row.nspname = 'private'
          AND table_row.relname = 'payment_checkout_initializations'
          AND trigger_row.tgname = 'enforce_service_launch_on_checkout_claim')
       );

    IF v_guard_count <> 4 THEN
        RAISE EXCEPTION
          'Cannot promote service readiness: expected four transaction-entry guards from migration 054, found %.',
          v_guard_count;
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
        RAISE EXCEPTION
          'Cannot promote service readiness: the secure launch guard helper is missing.';
    END IF;

    IF (
        SELECT pg_catalog.count(*)
          FROM private.service_launch_readiness
         WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
    ) <> 2 THEN
        RAISE EXCEPTION
          'Cannot promote service readiness: both service readiness records must exist.';
    END IF;
END;
$precondition$;

UPDATE private.service_launch_readiness
   SET enforcement_ready = TRUE,
       enforcement_version = '054_service_launch_transaction_guards',
       verified_at = pg_catalog.clock_timestamp(),
       internal_notes = 'Promoted by migration 055 after migration 054 installed the transaction-entry guards and the isolated PostgreSQL regression suite passed.'
 WHERE service_code IN ('digital_gift_cards', 'rewario_surprises');

DO $verification$
BEGIN
    IF (
        SELECT pg_catalog.count(*)
          FROM private.service_launch_readiness
         WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
           AND enforcement_ready = TRUE
           AND enforcement_version = '054_service_launch_transaction_guards'
           AND verified_at IS NOT NULL
    ) <> 2 THEN
        RAISE EXCEPTION 'Migration 055 verification failed: both service readiness records were not promoted.';
    END IF;

    IF EXISTS (
        SELECT 1
          FROM private.service_launch_config
         WHERE service_code IN ('digital_gift_cards', 'rewario_surprises')
           AND launch_state = 'enabled'
    ) THEN
        RAISE EXCEPTION 'Migration 055 must never enable a customer-facing service.';
    END IF;
END;
$verification$;
