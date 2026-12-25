DO $$
DECLARE
  v_signature TEXT := 'public.create_marketplace_merchant_onboarding_atomic(uuid,text,uuid,text,text,text,text,text)';
  v_name TEXT;
  v_admin UUID := gen_random_uuid();
  v_key UUID := gen_random_uuid();
  v_first_merchant UUID;
  v_second_merchant UUID;
  v_first_case UUID;
  v_second_case UUID;
  v_first_created BOOLEAN;
  v_second_created BOOLEAN;
  v_audit_count INTEGER;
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
       OR has_table_privilege('service_role', v_name, 'INSERT')
       OR has_table_privilege('service_role', v_name, 'UPDATE')
       OR has_table_privilege('service_role', v_name, 'DELETE') THEN
      RAISE EXCEPTION 'Merchant onboarding writes must be available only through audited atomic RPCs: %', v_name;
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

  -- Exercise the real transaction twice with the same actor, key and payload.
  -- The clean bootstrap database is disposable; this test data is not production data.
  INSERT INTO auth.users(id, aud, role, email, encrypted_password, email_confirmed_at)
  VALUES (v_admin, 'authenticated', 'authenticated',
    'merchant-onboarding-' || v_admin::text || '@example.invalid', 'not-a-login', now());

  SELECT merchant_id, verification_case_id, created
  INTO v_first_merchant, v_first_case, v_first_created
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_admin, 'super_admin', v_key, repeat('a', 64),
    'Smoke Test Retail Limited', 'Smoke Test Retail', 'https://example.invalid', 'merchant-onboarding-smoke-1'
  );

  SELECT merchant_id, verification_case_id, created
  INTO v_second_merchant, v_second_case, v_second_created
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_admin, 'super_admin', v_key, repeat('a', 64),
    'Smoke Test Retail Limited', 'Smoke Test Retail', 'https://example.invalid', 'merchant-onboarding-smoke-2'
  );

  IF v_first_created IS DISTINCT FROM TRUE OR v_second_created IS DISTINCT FROM FALSE
     OR v_first_merchant IS DISTINCT FROM v_second_merchant
     OR v_first_case IS DISTINCT FROM v_second_case THEN
    RAISE EXCEPTION 'Merchant onboarding retries must return the same merchant and case exactly once';
  END IF;

  IF (SELECT verification_status FROM public.marketplace_merchants WHERE id = v_first_merchant) <> 'pending'
     OR (SELECT merchant_status FROM public.marketplace_merchants WHERE id = v_first_merchant) <> 'pending'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id = v_first_merchant) <> 'not_signed'
     OR (SELECT case_status FROM public.marketplace_merchant_verification_cases WHERE id = v_first_case) <> 'opened' THEN
    RAISE EXCEPTION 'New merchant and verification case must remain pending and unapproved';
  END IF;

  SELECT count(*) INTO v_audit_count
  FROM public.administrative_activity_logs
  WHERE target_type = 'merchant' AND target_id = v_first_merchant::text
    AND module_name = 'merchant_governance' AND activity_type = 'create';

  IF v_audit_count <> 1 THEN
    RAISE EXCEPTION 'Merchant onboarding must create exactly one administrative audit record';
  END IF;
END $$;
