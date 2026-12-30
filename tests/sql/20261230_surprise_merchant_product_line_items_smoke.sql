-- Regression for merchant product lines attached to a physical Surprise.
DO $surprise_product$
DECLARE
  v_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_order_items'
      AND column_name='merchant_listing_id'
  ) THEN
    RAISE EXCEPTION 'Surprise order items must retain the approved merchant listing reference.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.surprise_orders'::regclass
      AND conname='surprise_order_requires_physical_card'
  ) THEN
    RAISE EXCEPTION 'Surprise orders must enforce a physical card on every order.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.surprise_order_items'::regclass
      AND conname='surprise_order_item_merchant_source_exclusive'
  ) THEN
    RAISE EXCEPTION 'Merchant listing and supplier offer sources must remain mutually exclusive.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.add_surprise_merchant_product_to_draft(uuid,uuid,uuid,integer)'::pg_catalog.regprocedure
  ) INTO v_definition;

  IF v_definition NOT LIKE '%gift_order_supported%'
     OR v_definition NOT LIKE '%verification_status%'
     OR v_definition NOT LIKE '%agreement_status%'
     OR v_definition NOT LIKE '%rewario_collect_and_deliver%'
     OR v_definition NOT LIKE '%store_state.name%'
  THEN
    RAISE EXCEPTION 'Merchant product attachment must validate approved partner eligibility and same-state fulfilment.';
  END IF;

  IF pg_catalog.has_function_privilege('anon',
      'public.add_surprise_merchant_product_to_draft(uuid,uuid,uuid,integer)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated',
      'public.add_surprise_merchant_product_to_draft(uuid,uuid,uuid,integer)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role',
      'public.add_surprise_merchant_product_to_draft(uuid,uuid,uuid,integer)','EXECUTE')
  THEN
    RAISE EXCEPTION 'Merchant product attachment RPC must be service-role-only.';
  END IF;

  RAISE NOTICE 'Physical Surprise product-plus-card schema, partner eligibility and service-role boundaries passed.';
END;
$surprise_product$;
