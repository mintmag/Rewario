DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.gift_card_designs
  WHERE design_code LIKE 'RW-LUX-%'
    AND publication_status='published'
    AND is_active=true
    AND supported_contexts @> ARRAY['digital_gift','physical_surprise','corporate_gift']::text[];
  IF v_count <> 320 THEN
    RAISE EXCEPTION 'Expected 320 published Rewario system card designs, found %.', v_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gifts'
      AND column_name='gift_choice_mode'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gifts'
      AND column_name='selected_redemption_snapshot'
  ) THEN
    RAISE EXCEPTION 'Digital gift choice mode and redemption snapshot columns are missing.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.gift_card_designs
    WHERE design_code LIKE 'RW-LUX-%'
      AND (layout_config->>'template_key') <> 'rewario-luxe-portrait-v1'
  ) THEN
    RAISE EXCEPTION 'A system card design is missing the trusted portrait template key.';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.surprise_print_specifications
  WHERE metadata->>'provisional'='true' AND production_ready=false;
  IF v_count <> 24 THEN
    RAISE EXCEPTION 'Expected 24 provisional physical card size/paper preferences, found %.', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.surprise_print_options o
  JOIN public.surprise_print_specifications s ON s.id=o.specification_id
  WHERE s.metadata->>'provisional'='true'
    AND o.is_customer_selectable=true
    AND o.base_price_minor=0 AND o.setup_fee_minor=0;
  IF v_count <> 24 THEN
    RAISE EXCEPTION 'Expected 24 quote-only selectable print preferences, found %.', v_count;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_specifications
    WHERE metadata->>'provisional'='true' AND production_ready=true
  ) THEN
    RAISE EXCEPTION 'Provisional print preferences must never be marked production-ready.';
  END IF;
END;
$$;

-- Assert both the specification records and the customer-selectable quote-only options.
