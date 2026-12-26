-- Stage 9.5.104: item identity and fulfilment checkpoint regression.
-- Run after the complete clean migration bootstrap in the isolated CI database.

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
  v_scan_a UUID;
  v_scan_b UUID;
  v_category UUID;
  v_product UUID;
BEGIN
  UPDATE private.service_launch_config SET launch_state = 'enabled' WHERE service_code = 'rewario_surprises';
  UPDATE private.state_customer_launch
     SET launch_state = 'enabled',
         digital_redemption_ready = TRUE,
         digital_verified_at = pg_catalog.now(),
         surprises_fulfilment_ready = TRUE,
         surprises_verified_at = pg_catalog.now()
   WHERE country_code = 'NG' AND state_code = 'NG-FC';

  INSERT INTO auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
  VALUES
    (v_sender, 'authenticated', 'authenticated', 'surprise-identity-sender-' || v_sender || '@example.test', '', now(), now()),
    (v_staff, 'authenticated', 'authenticated', 'surprise-identity-staff-' || v_staff || '@example.test', '', now(), now());

  INSERT INTO public.marketplace_categories (category_name, category_slug)
  VALUES ('CI Surprise Test Category', 'ci-surprise-' || replace(v_sender::text, '-', ''))
  RETURNING id INTO v_category;

  INSERT INTO public.marketplace_products (
    product_reference, category_id, product_name, product_slug, product_type
  ) VALUES (
    'CI-SURPRISE-' || replace(v_sender::text, '-', ''),
    v_category, 'CI Surprise Test Product',
    'ci-surprise-' || replace(v_sender::text, '-', ''), 'physical'
  ) RETURNING id INTO v_product;

  INSERT INTO public.surprise_orders (
    order_reference, sender_user_id, order_type, order_status, payment_status,
    recipient_name, recipient_phone, delivery_country_code, delivery_state, delivery_address, includes_physical_card,
    total_amount_minor, idempotency_key
  ) VALUES (
    'RWS-IDENTITY-' || replace(v_sender::text, '-', ''),
    v_sender, 'product_only', 'paid', 'paid',
    'Recipient A', '+234800000001', 'NG', 'Federal Capital Territory', 'Test delivery address A',
    false, 100000, 'rws-identity-a-' || v_sender
  ) RETURNING id INTO v_order_a;

  INSERT INTO public.surprise_orders (
    order_reference, sender_user_id, order_type, order_status, payment_status,
    recipient_name, recipient_phone, delivery_country_code, delivery_state, delivery_address, includes_physical_card,
    total_amount_minor, idempotency_key
  ) VALUES (
    'RWS-IDENTITY-B-' || replace(v_sender::text, '-', ''),
    v_sender, 'product_only', 'paid', 'paid',
    'Recipient B', '+234800000002', 'NG', 'Federal Capital Territory', 'Test delivery address B',
    false, 200000, 'rws-identity-b-' || v_sender
  ) RETURNING id INTO v_order_b;

  INSERT INTO public.surprise_order_items (
    order_id, product_id, product_name_snapshot, quantity,
    unit_price_minor, line_total_minor, currency_code
  )
  VALUES (v_order_a, v_product, 'Test item A', 1, 100000, 100000, 'NGN')
  RETURNING id INTO v_item_a;

  INSERT INTO public.surprise_order_items (
    order_id, product_id, product_name_snapshot, quantity,
    unit_price_minor, line_total_minor, currency_code
  )
  VALUES (v_order_b, v_product, 'Test item B', 1, 200000, 200000, 'NGN')
  RETURNING id INTO v_item_b;

  SELECT id, item_reference, scan_identifier INTO v_identity_a, v_ref_a, v_scan_a
  FROM public.surprise_item_fulfilment_identities
  WHERE surprise_order_item_id = v_item_a;

  SELECT id, item_reference, scan_identifier INTO v_identity_b, v_ref_b, v_scan_b
  FROM public.surprise_item_fulfilment_identities
  WHERE surprise_order_item_id = v_item_b;

  IF v_identity_a IS NULL OR v_identity_b IS NULL
     OR v_identity_a = v_identity_b OR v_ref_a = v_ref_b
     OR v_scan_a = v_scan_b
  THEN
    RAISE EXCEPTION 'Each Surprise item must have a distinct permanent identity';
  END IF;

  IF NOT has_column_privilege('authenticated', 'public.surprise_order_items', 'product_name_snapshot', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.surprise_order_items_customer', 'SELECT')
     OR has_table_privilege('authenticated', 'public.surprise_order_items', 'SELECT')
     OR has_column_privilege('authenticated', 'public.surprise_order_items', 'supplier_id', 'SELECT')
     OR has_column_privilege('authenticated', 'public.surprise_order_items', 'supplier_name_snapshot', 'SELECT')
     OR has_column_privilege('authenticated', 'public.surprise_order_items', 'supplier_offer_id', 'SELECT')
     OR EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'surprise_order_items_customer'
         AND column_name IN ('supplier_id', 'supplier_offer_id', 'supplier_name_snapshot', 'item_fulfilment_notes')
     )
  THEN
    RAISE EXCEPTION 'Customer column grants expose supplier data or hide public item data';
  END IF;

  -- Permanent labels cannot be rewritten after assignment.
  BEGIN
    UPDATE public.surprise_item_fulfilment_identities
       SET item_reference = 'RWSI-000000-AAAAAAAA'
     WHERE id = v_identity_a;
    RAISE EXCEPTION 'Fulfilment identity unexpectedly changed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Fulfilment identity unexpectedly changed' THEN
      RAISE;
    END IF;
  END;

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
      v_order_a, v_item_b, 'payment_verified', v_staff, 'rws-id-cross-order'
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
UPDATE private.service_launch_config SET launch_state = 'disabled' WHERE service_code = 'rewario_surprises';
UPDATE private.state_customer_launch
   SET launch_state = 'disabled',
       digital_redemption_ready = FALSE,
       digital_verified_at = NULL,
       surprises_fulfilment_ready = FALSE,
       surprises_verified_at = NULL
 WHERE country_code = 'NG' AND state_code = 'NG-FC';

END;
$test$;
