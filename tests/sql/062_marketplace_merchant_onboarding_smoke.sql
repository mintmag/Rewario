DO $$
DECLARE
  v_signature TEXT := 'public.create_marketplace_merchant_onboarding_atomic(uuid,text,uuid,text,text,text,text,text)';
  v_name TEXT;
BEGIN
  IF to_regclass('public.marketplace_merchant_onboarding_requests') IS NULL
     OR to_regclass('public.marketplace_merchant_verification_cases') IS NULL
     OR to_regclass('public.marketplace_merchant_verification_evidence') IS NULL THEN
    RAISE EXCEPTION 'Merchant onboarding and verification tables are missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_onboarding_requests'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_verification_cases'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_verification_evidence'::regclass) THEN
    RAISE EXCEPTION 'All merchant onboarding tables must have RLS enabled';
  END IF;

  FOREACH v_name IN ARRAY ARRAY[
    'public.marketplace_merchant_onboarding_requests',
    'public.marketplace_merchant_verification_cases',
    'public.marketplace_merchant_verification_evidence'
  ] LOOP
    IF has_table_privilege('anon', v_name, 'SELECT')
       OR has_table_privilege('authenticated', v_name, 'SELECT')
       OR has_table_privilege('anon', v_name, 'INSERT')
       OR has_table_privilege('authenticated', v_name, 'INSERT')
       OR has_table_privilege('anon', v_name, 'UPDATE')
       OR has_table_privilege('authenticated', v_name, 'UPDATE') THEN
      RAISE EXCEPTION 'Direct client access to private merchant verification data must remain revoked: %', v_name;
    END IF;
    IF NOT has_table_privilege('service_role', v_name, 'SELECT')
       OR NOT has_table_privilege('service_role', v_name, 'INSERT')
       OR NOT has_table_privilege('service_role', v_name, 'UPDATE') THEN
      RAISE EXCEPTION 'Trusted service role is missing required merchant onboarding access: %', v_name;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='create_marketplace_merchant_onboarding_atomic'
      AND p.prosecdef=TRUE AND array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Merchant onboarding RPC must be SECURITY DEFINER with an empty search_path';
  END IF;

  IF has_function_privilege('anon', v_signature, 'EXECUTE')
     OR has_function_privilege('authenticated', v_signature, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_signature, 'EXECUTE') THEN
    RAISE EXCEPTION 'Merchant onboarding RPC execution must be restricted to service_role';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.marketplace_merchant_onboarding_requests'::regclass
      AND conname='merchant_onboarding_completion_pair'
  ) THEN
    RAISE EXCEPTION 'Merchant onboarding idempotency completion invariant is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND tablename='marketplace_merchant_onboarding_requests'
      AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%idempotency_key%'
  ) THEN
    RAISE EXCEPTION 'Merchant onboarding idempotency key must be unique';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.audit_logs'::regclass AND tgname='audit_logs_immutable' AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Append-only audit protection must remain installed';
  END IF;
END $$;
