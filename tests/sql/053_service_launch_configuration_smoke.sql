-- Stage 9.5.108: independent service launch configuration regression.
-- Runs only after a clean local Supabase migration bootstrap in CI.

DO $test$
DECLARE
  v_super_admin UUID := '53000000-0000-4000-8000-000000000001';
  v_delegate UUID := '53000000-0000-4000-8000-000000000002';
  v_customer UUID := '53000000-0000-4000-8000-000000000003';
  v_gift_key UUID := '53000000-0000-4000-8000-000000000011';
  v_surprise_key UUID := '53000000-0000-4000-8000-000000000012';
  v_gift_pause_key UUID := '53000000-0000-4000-8000-000000000013';
  v_stale_key UUID := '53000000-0000-4000-8000-000000000014';
  v_conflict_key UUID := '53000000-0000-4000-8000-000000000015';
  v_result JSONB;
  v_replay JSONB;
  v_public JSONB;
  v_count INTEGER;
BEGIN
  IF (SELECT pg_catalog.count(*) FROM private.service_launch_config) <> 2
     OR EXISTS (
       SELECT 1 FROM private.service_launch_config
       WHERE launch_state <> 'disabled' OR version <> 1
     ) THEN
    RAISE EXCEPTION 'Both services must begin disabled at version 1.';
  END IF;

  INSERT INTO auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
  VALUES
    (v_super_admin, 'authenticated', 'authenticated', 'launch-super-admin@example.test', '', now(), now()),
    (v_delegate, 'authenticated', 'authenticated', 'launch-delegate@example.test', '', now(), now()),
    (v_customer, 'authenticated', 'authenticated', 'launch-customer@example.test', '', now(), now())
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role_key, scope_type, scope_id)
  VALUES (v_super_admin, 'super_admin', 'global', '*');

  INSERT INTO public.user_permissions (
    user_id, permission_key, scope_type, scope_id, granted_by, created_at, expires_at
  )
  VALUES (
    v_delegate, 'manage_service_launch_state', 'global', '*',
    v_super_admin, now(), now() + interval '1 hour'
  );

  IF private.service_launch_actor_role(v_super_admin) <> 'super_admin'
     OR private.service_launch_actor_role(v_delegate) <> 'delegated_admin'
     OR private.service_launch_actor_role(v_customer) IS NOT NULL THEN
    RAISE EXCEPTION 'Service launch role resolution did not enforce explicit global authority.';
  END IF;

  -- Migration 055 may promote readiness only after migration 054's
  -- transaction-entry guards are present. Both services must still start
  -- disabled; readiness does not itself launch a service.
  IF (
    SELECT pg_catalog.count(*)
    FROM private.service_launch_readiness
    WHERE enforcement_ready = TRUE
      AND enforcement_version = '054_service_launch_transaction_guards'
      AND verified_at IS NOT NULL
  ) <> 2 THEN
    RAISE EXCEPTION 'Both services must carry the verified migration 054 readiness marker.';
  END IF;

  -- Prove the administrator RPC remains fail-closed if the migration-owned
  -- readiness record is absent or withdrawn. This demotion exists only in
  -- this disposable CI database and is restored immediately after the test.
  UPDATE private.service_launch_readiness
  SET enforcement_ready = FALSE,
      enforcement_version = NULL,
      verified_at = NULL
  WHERE service_code = 'digital_gift_cards';

  BEGIN
    PERFORM public.change_service_launch_state(
      'digital_gift_cards', 'enabled', 'Must remain blocked before enforcement.',
      1, v_gift_key, v_super_admin, 'stage-9-5-108-readiness-block'
    );
    RAISE EXCEPTION 'Service was enabled while its readiness record was false.';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;

  UPDATE private.service_launch_readiness
  SET enforcement_ready = TRUE,
      enforcement_version = '054_service_launch_transaction_guards',
      verified_at = pg_catalog.now()
  WHERE service_code = 'digital_gift_cards';

  v_result := public.change_service_launch_state(
    'digital_gift_cards', 'enabled', 'Approved for controlled launch test.',
    1, v_gift_key, v_super_admin, 'stage-9-5-108-gift-enable'
  );

  IF v_result->>'launch_state' <> 'enabled'
     OR (v_result->>'version')::BIGINT <> 2
     OR v_result->>'replayed' <> 'false' THEN
    RAISE EXCEPTION 'Super-admin service state change returned an unexpected result.';
  END IF;

  v_replay := public.change_service_launch_state(
    'digital_gift_cards', 'enabled', 'Approved for controlled launch test.',
    1, v_gift_key, v_super_admin, 'stage-9-5-108-gift-enable'
  );

  IF v_replay->>'replayed' <> 'true'
     OR (v_replay->>'version')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'Identical idempotent replay did not return the original result.';
  END IF;

  -- Reusing an idempotency key with a different request must fail.
  BEGIN
    PERFORM public.change_service_launch_state(
      'digital_gift_cards', 'paused', 'Conflicting request.',
      1, v_gift_key, v_super_admin, 'stage-9-5-108-conflict'
    );
    RAISE EXCEPTION 'Conflicting idempotency-key reuse unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  -- A stale version must fail without changing the current state.
  BEGIN
    PERFORM public.change_service_launch_state(
      'digital_gift_cards', 'paused', 'Stale configuration test.',
      1, v_stale_key, v_super_admin, 'stage-9-5-108-stale'
    );
    RAISE EXCEPTION 'Stale service configuration version unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE '40001' THEN
    NULL;
  END;

  -- A normal customer cannot mutate service launch state.
  BEGIN
    PERFORM public.change_service_launch_state(
      'rewario_surprises', 'enabled', 'Unauthorised test.',
      1, '53000000-0000-4000-8000-000000000099', v_customer,
      'stage-9-5-108-unauthorised'
    );
    RAISE EXCEPTION 'Unauthorised customer launch-state change unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE '42501' THEN
    NULL;
  END;

  -- A specifically delegated, unexpired global permission is sufficient.
  v_result := public.change_service_launch_state(
    'rewario_surprises', 'coming_soon', 'Approved information-only launch test.',
    1, v_surprise_key, v_delegate, 'stage-9-5-108-surprises-coming-soon'
  );

  IF v_result->>'launch_state' <> 'coming_soon'
     OR (v_result->>'version')::BIGINT <> 2 THEN
    RAISE EXCEPTION 'Delegated global service launch permission was not honoured.';
  END IF;

  -- Changing one service must not change the other.
  v_result := public.change_service_launch_state(
    'digital_gift_cards', 'paused', 'Pause digital gifts only for isolation test.',
    2, v_gift_pause_key, v_super_admin, 'stage-9-5-108-gift-pause'
  );

  IF NOT EXISTS (
    SELECT 1 FROM private.service_launch_config
    WHERE service_code = 'digital_gift_cards'
      AND launch_state = 'paused' AND version = 3
  ) OR NOT EXISTS (
    SELECT 1 FROM private.service_launch_config
    WHERE service_code = 'rewario_surprises'
      AND launch_state = 'coming_soon' AND version = 2
  ) THEN
    RAISE EXCEPTION 'Independent service states were not preserved.';
  END IF;

  v_public := public.get_service_launch_status();
  IF pg_catalog.strpos(v_public::TEXT, 'internal_reason') > 0
     OR pg_catalog.strpos(v_public::TEXT, 'updated_by') > 0
     OR pg_catalog.strpos(v_public::TEXT, '53000000-0000-4000-8000-000000000001') > 0 THEN
    RAISE EXCEPTION 'Public service availability projection leaked administrative metadata.';
  END IF;

  SELECT pg_catalog.count(*) INTO v_count
  FROM private.service_launch_events
  WHERE actor_user_id IN (v_super_admin, v_delegate);

  IF v_count <> 3 OR EXISTS (
    SELECT 1 FROM private.service_launch_events
    WHERE administrative_activity_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Every state change must have an immutable event linked to its admin audit record.';
  END IF;

  -- Event history cannot be rewritten or deleted.
  BEGIN
    UPDATE private.service_launch_events
    SET reason = 'tampered'
    WHERE id = (
      SELECT id FROM private.service_launch_events
      ORDER BY occurred_at LIMIT 1
    );
    RAISE EXCEPTION 'Service launch event mutation unexpectedly succeeded.';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;

  IF pg_catalog.has_table_privilege('anon', 'private.service_launch_config', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'private.service_launch_config', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'private.service_launch_config', 'SELECT')
     OR pg_catalog.has_table_privilege('anon', 'private.service_launch_readiness', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'private.service_launch_readiness', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'private.service_launch_readiness', 'SELECT')
     OR pg_catalog.has_function_privilege('anon', 'public.change_service_launch_state(text,text,text,bigint,uuid,uuid,text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.change_service_launch_state(text,text,text,bigint,uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Private launch storage or privileged mutation is directly accessible.';
  END IF;
END;
$test$;
