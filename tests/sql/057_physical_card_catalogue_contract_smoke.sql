-- Stage 9.5.88 physical card catalogue schema and access regression.
-- Read-only assertions against the disposable clean Supabase database.
DO $physical_card_catalogue$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'surprise_print_specifications'
      AND column_name = 'size_tier'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Physical print specification size_tier is missing or nullable.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'surprise_print_options'
      AND column_name = 'is_customer_selectable'
      AND column_default IN ('false', 'false::boolean')
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Print options must default to not customer-selectable.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.surprise_print_specifications'::regclass
      AND conname = 'surprise_print_specification_size_tier_check'
  ) THEN
    RAISE EXCEPTION 'Physical card size tier allow-list constraint is missing.';
  END IF;

  IF pg_catalog.has_table_privilege('anon', 'public.surprise_print_specifications', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.surprise_print_specifications', 'SELECT')
     OR pg_catalog.has_table_privilege('anon', 'public.surprise_print_options', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.surprise_print_options', 'SELECT')
     OR pg_catalog.has_table_privilege('anon', 'public.surprise_packaging_options', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.surprise_packaging_options', 'SELECT') THEN
    RAISE EXCEPTION 'Customer roles must not directly read internal print or packaging tables.';
  END IF;

  IF NOT (
    SELECT bool_and(c.relrowsecurity)
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (
        'surprise_print_specifications',
        'surprise_print_options',
        'surprise_packaging_options'
      )
  ) THEN
    RAISE EXCEPTION 'RLS must remain enabled on physical print and packaging tables.';
  END IF;
END;
$physical_card_catalogue$;
