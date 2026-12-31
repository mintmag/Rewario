-- Migration 047 actor audit and country-scope regression checks.
INSERT INTO auth.users(id) VALUES ('52000000-0000-4000-8000-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.gift_access_sessions(gift_id,access_token_hash,session_scope,session_status,expires_at)
VALUES (
  '50000000-0000-4000-8000-000000000002',
  repeat('d',64),
  'redemption',
  'active',
  NOW() + INTERVAL '10 minutes'
);

DO $test$
DECLARE
  v_actor UUID := '52000000-0000-4000-8000-000000000001';
  v_option UUID;
  v_result JSONB;
  v_order_id UUID;
  v_release_order_id UUID;
  v_country CHAR(2);
  v_actor_id UUID;
  v_actor_type TEXT;
  v_event_source TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='super_admin' AND permission_key='manage_gift_redemptions'
  ) OR NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key='fulfilment_manager' AND permission_key='manage_gift_redemptions'
  ) THEN
    RAISE EXCEPTION 'Gift redemption management permission was not assigned to the intended roles.';
  END IF;

  IF pg_catalog.has_function_privilege('anon','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('anon','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
  THEN
    RAISE EXCEPTION 'Actor-aware fulfilment and release functions are not service-role-only.';
  END IF;

  SELECT id INTO v_option
  FROM public.gift_redemption_options
  WHERE option_code='airtime_ng' AND is_enabled=TRUE;

  v_result := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000002',
    repeat('d',64),
    v_option,
    100,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'stage047-fulfilment-audit-0001',
    NULL
  );
  v_order_id := (v_result->>'order_id')::UUID;

  UPDATE public.gift_redemption_orders
  SET country_code='US'
  WHERE id=v_order_id;
  SELECT country_code INTO v_country
  FROM public.gift_redemption_orders WHERE id=v_order_id;
  IF v_country <> 'NG' THEN
    RAISE EXCEPTION 'Order country scope could be overwritten by a caller.';
  END IF;

  v_result := public.fulfill_gift_redemption_order(v_order_id,'ADMIN-REF-047',v_actor);
  SELECT fulfilled_by INTO v_actor_id
  FROM public.gift_redemption_orders WHERE id=v_order_id;
  SELECT actor_type,event_source INTO v_actor_type,v_event_source
  FROM public.gift_events
  WHERE gift_id='50000000-0000-4000-8000-000000000002'
    AND event_type='gift_redemption_fulfilled'
  ORDER BY created_at DESC LIMIT 1;

  IF v_result->>'status' <> 'fulfilled'
     OR v_actor_id <> v_actor
     OR v_actor_type <> 'admin'
     OR v_event_source <> 'admin_app'
  THEN
    RAISE EXCEPTION 'Fulfilment did not persist the verified administrative actor audit.';
  END IF;

  v_result := public.reserve_gift_redemption_order(
    '50000000-0000-4000-8000-000000000002',
    repeat('d',64),
    v_option,
    100,
    '{"phone_number":"+2348012345678","network":"mtn"}'::JSONB,
    'stage047-release-audit-0001',
    NULL
  );
  v_release_order_id := (v_result->>'order_id')::UUID;

  PERFORM public.release_gift_redemption_order(
    v_release_order_id,
    'failed',
    'Manual fulfilment is not enabled in this test.',
    v_actor
  );

  SELECT released_by INTO v_actor_id
  FROM public.gift_redemption_orders WHERE id=v_release_order_id;
  SELECT actor_type,event_source INTO v_actor_type,v_event_source
  FROM public.gift_events
  WHERE gift_id='50000000-0000-4000-8000-000000000002'
    AND event_type='gift_redemption_failed'
  ORDER BY created_at DESC LIMIT 1;

  IF v_actor_id <> v_actor
     OR v_actor_type <> 'admin'
     OR v_event_source <> 'admin_app'
  THEN
    RAISE EXCEPTION 'Release did not persist the verified administrative actor audit.';
  END IF;
END;
$test$;
