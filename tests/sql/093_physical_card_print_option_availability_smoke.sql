-- Stage 9.5.201: temporary print-stock availability controls.
DO $test$
DECLARE
  v_default boolean;
  v_function text;
BEGIN
  SELECT column_default::text INTO v_function
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='surprise_print_options'
    AND column_name='is_temporarily_unavailable';
  IF v_function IS NULL OR v_function NOT IN ('false','false::boolean') THEN
    RAISE EXCEPTION 'Print options must default to available.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid='public.surprise_print_options'::regclass
      AND attname='is_temporarily_unavailable' AND NOT attisdropped
  ) THEN RAISE EXCEPTION 'Temporary availability column is missing.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.physical_card_catalogue_admin_events'::regclass
      AND conname='physical_card_catalogue_admin_events_action_code_check'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%print_option_paused%'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%print_option_resumed%'
  ) THEN RAISE EXCEPTION 'Pause/resume audit action codes are missing.'; END IF;
  SELECT pg_catalog.pg_get_functiondef('public.apply_physical_card_catalogue_admin_action(uuid,text,uuid,text,text)'::regprocedure)
    INTO v_function;
  IF v_function NOT LIKE '%is_temporarily_unavailable%'
     OR v_function NOT LIKE '%print_option_paused%'
     OR v_function NOT LIKE '%print_option_resumed%' THEN
    RAISE EXCEPTION 'Atomic catalogue action RPC does not implement pause/resume.';
  END IF;
END;
$test$;
