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
END;
$$;
