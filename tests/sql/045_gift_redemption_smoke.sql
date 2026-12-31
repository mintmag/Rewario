DO $test$
DECLARE
  v_result JSONB;
  v_before BIGINT;
  v_after BIGINT;
BEGIN
  SELECT count(*) INTO v_before FROM public.gift_access_sessions;

  v_result := public.create_gift_redemption_session(
    '40000000-0000-4000-8000-000000000005', repeat('1',64),
    pg_catalog.clock_timestamp() + INTERVAL '10 minutes', NULL
  );
  IF v_result->>'gift_status' <> 'opened'
     OR v_result->>'currency_code' <> 'NGN'
     OR v_result->>'remaining_value_minor' <> '50000'
     OR (SELECT session_scope FROM public.gift_access_sessions WHERE id=(v_result->>'session_id')::UUID) <> 'redemption'
  THEN RAISE EXCEPTION 'Opened gift redemption authorization session was not created correctly.'; END IF;

  v_result := public.create_gift_redemption_session(
    '40000000-0000-4000-8000-000000000006', repeat('2',64),
    pg_catalog.clock_timestamp() + INTERVAL '10 minutes', NULL
  );
  IF v_result->>'gift_status' <> 'partially_redeemed'
  THEN RAISE EXCEPTION 'Partially redeemed gift should permit remaining-value authorization.'; END IF;

  BEGIN
    PERFORM public.create_gift_redemption_session(
      '40000000-0000-4000-8000-000000000007', repeat('c',64),
      pg_catalog.clock_timestamp() + INTERVAL '10 minutes', NULL
    );
    RAISE EXCEPTION 'Fully redeemed gift was authorized.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Fully redeemed gift was authorized.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.create_gift_redemption_session(
      '40000000-0000-4000-8000-000000000008', repeat('d',64),
      pg_catalog.clock_timestamp() + INTERVAL '10 minutes', NULL
    );
    RAISE EXCEPTION 'Refunded gift was authorized.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Refunded gift was authorized.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.create_gift_redemption_session(
      '40000000-0000-4000-8000-000000000005', 'bad-hash',
      pg_catalog.clock_timestamp() + INTERVAL '10 minutes', NULL
    );
    RAISE EXCEPTION 'Malformed access-token hash was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Malformed access-token hash was accepted.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.create_gift_redemption_session(
      '40000000-0000-4000-8000-000000000005', repeat('e',64),
      pg_catalog.clock_timestamp() + INTERVAL '1 hour', NULL
    );
    RAISE EXCEPTION 'Overlong redemption session was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Overlong redemption session was accepted.' THEN RAISE; END IF;
  END;

  SELECT count(*) INTO v_after FROM public.gift_access_sessions;
  IF v_after <> v_before + 2 THEN
    RAISE EXCEPTION 'Rejected redemption authorization attempts created sessions.';
  END IF;

  IF pg_catalog.has_function_privilege('anon','public.create_gift_redemption_session(uuid,text,timestamp with time zone,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.create_gift_redemption_session(uuid,text,timestamp with time zone,uuid)','EXECUTE')
  THEN RAISE EXCEPTION 'Untrusted role can create redemption sessions.'; END IF;
END;
$test$;

SELECT 'Migration 045 redemption authorization tests passed.' AS result;
