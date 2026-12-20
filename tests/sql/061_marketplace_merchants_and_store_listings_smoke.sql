DO $$
BEGIN
  IF to_regclass('public.marketplace_merchants') IS NULL
     OR to_regclass('public.marketplace_merchant_stores') IS NULL
     OR to_regclass('public.marketplace_merchant_product_listings') IS NULL THEN
    RAISE EXCEPTION 'Merchant marketplace tables are missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.marketplace_merchants'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.marketplace_merchant_stores'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.marketplace_merchant_product_listings'::regclass) THEN
    RAISE EXCEPTION 'Merchant marketplace tables must have RLS enabled';
  END IF;

  IF has_table_privilege('anon', 'public.marketplace_merchants', 'SELECT')
     OR has_table_privilege('authenticated', 'public.marketplace_merchants', 'SELECT')
     OR has_table_privilege('anon', 'public.marketplace_merchant_stores', 'SELECT')
     OR has_table_privilege('authenticated', 'public.marketplace_merchant_stores', 'SELECT')
     OR has_table_privilege('anon', 'public.marketplace_merchant_product_listings', 'SELECT')
     OR has_table_privilege('authenticated', 'public.marketplace_merchant_product_listings', 'SELECT') THEN
    RAISE EXCEPTION 'Direct client access to merchant records must remain revoked';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.marketplace_merchants', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.marketplace_merchant_stores', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.marketplace_merchant_product_listings', 'SELECT') THEN
    RAISE EXCEPTION 'Trusted service role must retain merchant marketplace access';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.marketplace_merchant_product_listings'::regclass
      AND conname = 'merchant_listing_validity_check'
  ) THEN
    RAISE EXCEPTION 'Merchant listing validity constraint is missing';
  END IF;
END $$;

SELECT
  true AS merchant_tables_present,
  true AS rls_enabled,
  true AS direct_client_access_revoked,
  true AS service_role_access_available,
  true AS listing_validity_guard_present;
