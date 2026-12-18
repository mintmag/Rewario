-- Migration 044 recipient reveal-session smoke tests.
INSERT INTO public.digital_gifts(id,gift_reference,status)
VALUES
 ('40000000-0000-4000-8000-000000000001','RWREVEALTEST0001','activated'),
 ('40000000-0000-4000-8000-000000000002','RWREVEALTEST0002','delivered'),
 ('40000000-0000-4000-8000-000000000003','RWREVEALTEST0003','scheduled'),
 ('40000000-0000-4000-8000-000000000004','RWREVEALTEST0004','scheduled'),
 ('40000000-0000-4000-8000-000000000005','RWREVEALTEST0005','opened'),
 ('40000000-0000-4000-8000-000000000006','RWREVEALTEST0006','partially_redeemed'),
 ('40000000-0000-4000-8000-000000000007','RWREVEALTEST0007','redeemed'),
 ('40000000-0000-4000-8000-000000000008','RWREVEALTEST0008','refunded');

UPDATE public.digital_gifts
SET scheduled_delivery_at = pg_catalog.clock_timestamp() + INTERVAL '1 day'
WHERE id='40000000-0000-4000-8000-000000000003';
UPDATE public.digital_gifts
SET scheduled_delivery_at = pg_catalog.clock_timestamp() - INTERVAL '1 minute'
WHERE id='40000000-0000-4000-8000-000000000004';

DO $test$
DECLARE
  v_result JSONB;
  v_session_count BIGINT;
BEGIN
  v_result := public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000001',
    repeat('a',64),
    pg_catalog.clock_timestamp() + INTERVAL '10 minutes',
    NULL
  );
  IF v_result->>'gift_status' <> 'opened'
     OR (SELECT status FROM public.digital_gifts WHERE id='40000000-0000-4000-8000-000000000001') <> 'opened'
     OR (SELECT count(*) FROM public.gift_access_sessions WHERE gift_id='40000000-0000-4000-8000-000000000001' AND session_scope='reveal') <> 1
     OR (SELECT count(*) FROM public.gift_events WHERE gift_id='40000000-0000-4000-8000-000000000001' AND event_type='gift_revealed') <> 1
     OR (SELECT count(*) FROM public.gift_access_attempts WHERE gift_id='40000000-0000-4000-8000-000000000001' AND attempt_result='successful') <> 1
  THEN RAISE EXCEPTION 'Activated gift reveal did not create the expected session and lifecycle records.'; END IF;

  PERFORM public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000002',repeat('b',64),
    pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
  );
  IF (SELECT status FROM public.digital_gifts WHERE id='40000000-0000-4000-8000-000000000002') <> 'opened'
  THEN RAISE EXCEPTION 'Delivered gift did not transition to opened.'; END IF;

  PERFORM public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000004',repeat('c',64),
    pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
  );
  IF (SELECT status FROM public.digital_gifts WHERE id='40000000-0000-4000-8000-000000000004') <> 'opened'
  THEN RAISE EXCEPTION 'Due scheduled gift did not transition to opened.'; END IF;

  PERFORM public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000005',repeat('d',64),
    pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
  );
  PERFORM public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000006',repeat('e',64),
    pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
  );
  PERFORM public.create_gift_reveal_session(
    '40000000-0000-4000-8000-000000000007',repeat('f',64),
    pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
  );

  SELECT count(*) INTO v_session_count FROM public.gift_access_sessions;
  BEGIN
    PERFORM public.create_gift_reveal_session(
      '40000000-0000-4000-8000-000000000003',repeat('1',64),
      pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
    );
    RAISE EXCEPTION 'Future scheduled gift was revealed.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Future scheduled gift was revealed.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.create_gift_reveal_session(
      '40000000-0000-4000-8000-000000000008',repeat('2',64),
      pg_catalog.clock_timestamp()+INTERVAL '10 minutes',NULL
    );
    RAISE EXCEPTION 'Refunded gift was revealed.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Refunded gift was revealed.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.create_gift_reveal_session(
      '40000000-0000-4000-8000-000000000001',repeat('3',64),
      pg_catalog.clock_timestamp()+INTERVAL '1 hour',NULL
    );
    RAISE EXCEPTION 'Overlong reveal session was accepted.';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Overlong reveal session was accepted.' THEN RAISE; END IF;
  END;

  IF (SELECT count(*) FROM public.gift_access_sessions) <> v_session_count
  THEN RAISE EXCEPTION 'Rejected reveal requests created sessions.'; END IF;

  IF pg_catalog.has_function_privilege('anon','public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)','EXECUTE')
  THEN RAISE EXCEPTION 'Untrusted role can create reveal sessions.'; END IF;
END;
$test$;

SELECT 'Migration 044 gift reveal session tests passed.' AS result;
