INSERT INTO public.digital_gifts(id,status,currency_code,remaining_value_minor)
VALUES
 ('50000000-0000-4000-8000-000000000001','opened','NGN',10000),
 ('50000000-0000-4000-8000-000000000002','opened','NGN',5000);

INSERT INTO public.gift_value_accounts(id,gift_id,currency_code,balance_minor,status)
VALUES
 ('51000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','NGN',10000,'active'),
 ('51000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002','NGN',5000,'active');

INSERT INTO public.gift_access_sessions(gift_id,access_token_hash,session_scope,session_status,expires_at)
VALUES
 ('50000000-0000-4000-8000-000000000001',repeat('a',64),'redemption','active',NOW()+INTERVAL '10 minutes'),
 ('50000000-0000-4000-8000-000000000001',repeat('b',64),'reveal','active',NOW()+INTERVAL '10 minutes'),
 ('50000000-0000-4000-8000-000000000002',repeat('c',64),'redemption','active',NOW()-INTERVAL '1 minute');

UPDATE public.gift_redemption_options
SET is_enabled = TRUE
WHERE option_code = 'airtime_ng';

DO $test$
DECLARE
  v_airtime UUID;
  v_voucher UUID;
  v_result JSONB;
  v_order_id UUID;
  v_replay JSONB;
  v_ledger_count BIGINT;
  v_reserved BIGINT;
  v_balance BIGINT;
  v_remaining BIGINT;
  v_status TEXT;
BEGIN
  SELECT id INTO v_airtime FROM public.gift_redemption_options WHERE option_code='airtime_ng';
  SELECT id INTO v_voucher FROM public.gift_redemption_options WHERE option_code='merchant_voucher_ng';

  IF (SELECT count(*) FROM public.gift_redemption_options WHERE is_enabled=FALSE) <> 3 THEN
    RAISE EXCEPTION 'Seeded redemption options must remain disabled by default.';
  END IF;

  v_result := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000001',
    repeat('a',64),
    v_airtime,
    3000,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'redemption-order-idempotency-001',
    NULL
  );
  v_order_id := (v_result->>'order_id')::UUID;

  IF v_result->>'status' <> 'pending'
     OR v_result->>'available_value_minor' <> '7000'
     OR v_result->>'replayed' <> 'false'
  THEN RAISE EXCEPTION 'Redemption order reservation response is incorrect.'; END IF;

  SELECT balance_minor,reserved_balance_minor
  INTO v_balance,v_reserved
  FROM public.gift_value_accounts
  WHERE gift_id='50000000-0000-4000-8000-000000000001';
  SELECT remaining_value_minor INTO v_remaining FROM public.digital_gifts WHERE id='50000000-0000-4000-8000-000000000001';
  SELECT count(*) INTO v_ledger_count FROM public.gift_value_ledger_entries;

  IF v_balance <> 10000 OR v_reserved <> 3000 OR v_remaining <> 7000 OR v_ledger_count <> 0
  THEN RAISE EXCEPTION 'Reservation must not debit the ledger or account balance.'; END IF;

  v_replay := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000001',
    repeat('a',64),
    v_airtime,
    3000,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'redemption-order-idempotency-001',
    NULL
  );
  IF v_replay->>'order_id' <> v_order_id::TEXT OR v_replay->>'replayed' <> 'true'
  THEN RAISE EXCEPTION 'Idempotent reservation did not return the original order.'; END IF;

  BEGIN
    PERFORM public.reserve_gift_redemption_order(
      '50000000-0000-4000-8000-000000000001',repeat('a',64),v_airtime,2500,
      '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
      'redemption-order-idempotency-001',NULL
    );
    RAISE EXCEPTION 'Reused idempotency key with changed amount was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Reused idempotency key with changed amount was accepted.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.reserve_gift_redemption_order(
      '50000000-0000-4000-8000-000000000001',repeat('a',64),v_airtime,8000,
      '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
      'redemption-order-idempotency-002',NULL
    );
    RAISE EXCEPTION 'Order exceeding unreserved gift value was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Order exceeding unreserved gift value was accepted.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.reserve_gift_redemption_order(
      '50000000-0000-4000-8000-000000000001',repeat('a',64),v_voucher,1000,
      '{"offer_reference":"VOUCHER-01"}'::JSONB,
      'redemption-order-idempotency-003',NULL
    );
    RAISE EXCEPTION 'Disabled redemption option was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Disabled redemption option was accepted.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.reserve_gift_redemption_order(
      '50000000-0000-4000-8000-000000000001',repeat('b',64),v_airtime,1000,
      '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
      'redemption-order-idempotency-004',NULL
    );
    RAISE EXCEPTION 'Reveal-scoped session was accepted for redemption.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Reveal-scoped session was accepted for redemption.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.reserve_gift_redemption_order(
      '50000000-0000-4000-8000-000000000002',repeat('c',64),v_airtime,1000,
      '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
      'redemption-order-idempotency-005',NULL
    );
    RAISE EXCEPTION 'Expired redemption session was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Expired redemption session was accepted.' THEN RAISE; END IF;
  END;

  v_result := public.fulfill_gift_redemption_order(v_order_id,'PROVIDER-REF-001');
  SELECT balance_minor,reserved_balance_minor INTO v_balance,v_reserved
  FROM public.gift_value_accounts WHERE gift_id='50000000-0000-4000-8000-000000000001';
  SELECT remaining_value_minor,status INTO v_remaining,v_status
  FROM public.digital_gifts WHERE id='50000000-0000-4000-8000-000000000001';
  SELECT count(*) INTO v_ledger_count FROM public.gift_value_ledger_entries;

  IF v_result->>'status' <> 'fulfilled'
     OR v_balance <> 7000 OR v_reserved <> 0 OR v_remaining <> 7000
     OR v_status <> 'partially_redeemed' OR v_ledger_count <> 1
  THEN RAISE EXCEPTION 'Fulfilment did not atomically debit the reserved gift value.'; END IF;

  v_replay := public.fulfill_gift_redemption_order(v_order_id,'PROVIDER-REF-001');
  SELECT count(*) INTO v_ledger_count FROM public.gift_value_ledger_entries;
  IF v_replay->>'replayed' <> 'true' OR v_ledger_count <> 1
  THEN RAISE EXCEPTION 'Fulfilment retry duplicated the ledger debit.'; END IF;

  v_result := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000001',
    repeat('a',64),
    v_airtime,
    7000,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'redemption-order-idempotency-006',
    NULL
  );
  v_order_id := (v_result->>'order_id')::UUID;

  BEGIN
    PERFORM public.post_gift_value_ledger_entry(
      '51000000-0000-4000-8000-000000000001',
      '50000000-0000-4000-8000-000000000001',
      'redemption','debit',1,'reserved-balance-protection-test',
      'test',NULL,'Must not spend reserved value.','{}'::JSONB,NULL
    );
    RAISE EXCEPTION 'Ledger debit spent value reserved for an order.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Ledger debit spent value reserved for an order.' THEN RAISE; END IF;
  END;

  v_result := public.release_gift_redemption_order(v_order_id,'failed','Provider fulfilment is not enabled.');
  SELECT balance_minor,reserved_balance_minor INTO v_balance,v_reserved
  FROM public.gift_value_accounts WHERE gift_id='50000000-0000-4000-8000-000000000001';
  SELECT remaining_value_minor INTO v_remaining FROM public.digital_gifts WHERE id='50000000-0000-4000-8000-000000000001';
  SELECT count(*) INTO v_ledger_count FROM public.gift_value_ledger_entries;

  IF v_result->>'status' <> 'failed'
     OR v_balance <> 7000 OR v_reserved <> 0 OR v_remaining <> 7000
     OR v_ledger_count <> 1
  THEN RAISE EXCEPTION 'Failed order did not release its reservation without a debit.'; END IF;

  v_replay := public.release_gift_redemption_order(v_order_id,'failed','Provider fulfilment is not enabled.');
  IF v_replay->>'replayed' <> 'true'
  THEN RAISE EXCEPTION 'Repeated release was not idempotent.'; END IF;

  v_result := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000001',
    repeat('a',64),
    v_airtime,
    7000,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'redemption-order-idempotency-007',
    NULL
  );
  v_order_id := (v_result->>'order_id')::UUID;
  PERFORM public.fulfill_gift_redemption_order(v_order_id,'PROVIDER-REF-002');

  SELECT balance_minor,reserved_balance_minor INTO v_balance,v_reserved
  FROM public.gift_value_accounts WHERE gift_id='50000000-0000-4000-8000-000000000001';
  SELECT remaining_value_minor,status INTO v_remaining,v_status
  FROM public.digital_gifts WHERE id='50000000-0000-4000-8000-000000000001';

  IF v_balance <> 0 OR v_reserved <> 0 OR v_remaining <> 0 OR v_status <> 'redeemed'
  THEN RAISE EXCEPTION 'Fully fulfilled gift should be redeemed with zero remaining value.'; END IF;

  IF pg_catalog.has_function_privilege('anon','public.reserve_gift_redemption_order(uuid,text,uuid,bigint,jsonb,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.reserve_gift_redemption_order(uuid,text,uuid,bigint,jsonb,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('anon','public.fulfill_gift_redemption_order(uuid,text)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.release_gift_redemption_order(uuid,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Untrusted role can invoke redemption order RPCs.'; END IF;
END;
$test$;

SELECT 'Migration 046 gift redemption order tests passed.' AS result;
