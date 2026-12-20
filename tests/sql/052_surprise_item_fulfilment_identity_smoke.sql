-- Stage 9.5.104: item identity and fulfilment checkpoint regression.
-- Run after the complete clean migration bootstrap in the isolated CI database.

BEGIN;

DO $test$
DECLARE
  v_sender UUID := gen_random_uuid();
  v_order_a UUID;
  v_order_b UUID;
  v_item_a UUID;
  v_item_b UUID;
  v_identity_a UUID;
  v_identity_b UUID;
  v_staff UUID := gen_random_uuid();
  v_ref_a TEXT;
  v_ref_b TEXT;
BEGIN
  INSERT INTO auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
  VALUES
    (v_sender, 'authenticated', 'authenticated', 'surprise-identity-sender-' || v_sender || '@example.test', '', now(), now()),
    (v_staff, 'authenticated', 'authenticated', 'surprise-identity-staff-' || v_staff || '@example.test', '', now(), now());

  INSERT INTO public.surprise_orders (
    order_reference, sender_user_id, order_type, order_status, payment_status,
    recipient_name, recipient_phone, delivery_address, includes_physical_card,
    total_amount_minor, idempotency_key
  ) VALUES (
    'RWS-IDENTITY-' || replace(v_sender::text, '-', ''),
    v_sender, 'product_only', 'paid', 'paid',
    'Recipient A', '+234800000001', 'Test delivery address A',
    false, 100000, 'rws-identity-a-' || v_sender
  ) RETURNING id INTO v_order_a;

  INSERT INTO public.surprise_orders (
    order_reference, sender_user_id, order_type, order_status, payment_status,
    recipient_name, recipient_phone, delivery_address, includes_physical_card,
    total_amount_minor, idempotency_key
  ) VALUES (
    'RWS-IDENTITY-B-' || replace(v_sender::text, '-', ''),
    v_sender, 'product_only', 'paid', 'paid',
    'Recipient B', '+234800000002', 'Test delivery address B',
    false, 200000, 'rws-identity-b-' || v_sender
  ) RETURNING id INTO v_order_b;

  INSERT INTO public.surprise_order_items (
    order_id, product_id, product_name_snapshot, quantity,
    unit_price_minor, line_total_minor, currency_code
  )
  SELECT v_order_a, p.id, 'Test item A', 1, 100000, 100000, 'NGN'
  FROM public.marketplace_products p
  LIMIT 1
  RETURNING id INTO v_item_a;

  INSERT INTO public.surprise_order_items (
    order_id, product_id, product_name_snapshot, quantity,
    unit_price_minor, line_total_minor, currency_code
  )
  SELECT v_order_b, p.id, 'Test item B', 1, 200000, 200000, 'NGN'
  FROM public.marketplace_products p
  LIMIT 1
  RETURNING id INTO v_item_b;

  IF v_item_a IS NULL OR v_item_b IS NULL THEN
    RAISE EXCEPTION 'Fixture requires at least one canonical marketplace product';
  END IF;

  SELECT id, item_reference INTO v_identity_a, v_ref_a
  FROM public.surprise_item_fulfilment_identities
  WHERE surprise_order_item_id = v_item_a;

  SELECT id, item_reference INTO v_identity_b, v_ref_b
  FROM public.surprise_item_fulfilment_identities
  WHERE surprise_order_item_id = v_item_b;

  IF v_identity_a IS NULL OR v_identity_b IS NULL
     OR v_identity_a = v_identity_b OR v_ref_a = v_ref_b
  THEN
    RAISE EXCEPTION 'Each Surprise item must have a distinct permanent identity';
  END IF;

  -- A valid first checkpoint and its next step are accepted.
  INSERT INTO public.surprise_item_fulfilment_checkpoints (
    order_id, surprise_order_item_id, checkpoint_code, staff_user_id, idempotency_key
  ) VALUES (
    v_order_a, v_item_a, 'payment_verified', v_staff, 'rws-id-a-payment'
  );

  INSERT INTO public.surprise_item_fulfilment_checkpoints (
    order_id, surprise_order_item_id, checkpoint_code, staff_user_id, idempotency_key
  ) VALUES (
    v_order_a, v_item_a, 'item_available_confirmed', v_staff, 'rws-id-a-available'
  );

  -- Cross-order item binding is rejected by the composite foreign key.
  BEGIN
    INSERT INTO public.surprise_item_fulfilment_checkpoints (
      order_id, surprise_order_item_id, checkpoint_code, staff_user_id, idempotency_key
    ) VALUES (
      v_order_b, v_item_a, 'payment_verified', v_staff, 'rws-id-cross-order'
    );
    RAISE EXCEPTION 'Cross-order fulfilment checkpoint unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- A later checkpoint cannot skip picking.
  BEGIN
    INSERT INTO public.surprise_item_fulfilment_checkpoints (
      order_id, surprise_order_item_id, checkpoint_code, staff_user_id, idempotency_key
    ) VALUES (
      v_order_a, v_item_a, 'item_packed', v_staff, 'rws-id-skip-pick'
    );
    RAISE EXCEPTION 'Out-of-order fulfilment checkpoint unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Out-of-order fulfilment checkpoint unexpectedly succeeded' THEN
      RAISE;
    END IF;
  END;

  -- A duplicate stage cannot be recorded twice.
  BEGIN
    INSERT INTO public.surprise_item_fulfilment_checkpoints (
      order_id, surprise_order_item_id, checkpoint_code, staff_user_id, idempotency_key
    ) VALUES (
      v_order_a, v_item_a, 'payment_verified', v_staff, 'rws-id-a-payment-duplicate'
    );
    RAISE EXCEPTION 'Duplicate checkpoint unexpectedly succeeded';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END;
$test$;

ROLLBACK;
