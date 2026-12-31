-- Stage 9.5.181: VTU credit reservation and refund security smoke.
-- Read-only catalogue checks; no customer balance or transaction is modified.
DO $$
DECLARE
  v_table_oid OID;
  v_reserve_oid OID;
  v_outcome_oid OID;
BEGIN
  SELECT c.oid INTO v_table_oid
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'vtu_transactions';

  IF v_table_oid IS NULL THEN
    RAISE EXCEPTION 'vtu_transactions table is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid = v_table_oid) THEN
    RAISE EXCEPTION 'VTU transaction RLS is not enabled';
  END IF;
  IF has_table_privilege('anon', v_table_oid, 'SELECT')
    OR has_table_privilege('authenticated', v_table_oid, 'SELECT') THEN
    RAISE EXCEPTION 'VTU transaction records are exposed to client roles';
  END IF;
  IF NOT has_table_privilege('service_role', v_table_oid, 'SELECT') THEN
    RAISE EXCEPTION 'Service role cannot read VTU transaction records';
  END IF;

  SELECT p.oid INTO v_reserve_oid
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'reserve_vtu_purchase'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
      'p_user_id uuid, p_service_type text, p_network_code text, p_recipient_phone text, p_amount_minor bigint, p_product_code text, p_provider_request_id text, p_idempotency_key text';

  SELECT p.oid INTO v_outcome_oid
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'record_vtu_provider_outcome'
    AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
      'p_transaction_id uuid, p_provider_status text, p_provider_transaction_id text, p_failure_code text, p_failure_message text, p_response_summary jsonb';

  IF v_reserve_oid IS NULL OR v_outcome_oid IS NULL THEN
    RAISE EXCEPTION 'VTU reservation or outcome RPC is missing';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid = v_reserve_oid)
    OR NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid = v_outcome_oid) THEN
    RAISE EXCEPTION 'VTU ledger RPCs must execute as security definer';
  END IF;
  IF has_function_privilege('anon', v_reserve_oid, 'EXECUTE')
    OR has_function_privilege('authenticated', v_reserve_oid, 'EXECUTE')
    OR has_function_privilege('anon', v_outcome_oid, 'EXECUTE')
    OR has_function_privilege('authenticated', v_outcome_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'VTU ledger RPCs are exposed to client roles';
  END IF;
  IF NOT has_function_privilege('service_role', v_reserve_oid, 'EXECUTE')
    OR NOT has_function_privilege('service_role', v_outcome_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Service role cannot execute VTU ledger RPCs';
  END IF;

  RAISE NOTICE 'Stage 9.5.181 VTU credit reservation and refund security smoke passed.';
END;
$$;
