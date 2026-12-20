DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_key UUID := gen_random_uuid();
  v_supplier UUID;
  v_supplier_replay UUID;
  v_case UUID;
  v_case_replay UUID;
  v_created BOOLEAN;
  v_supplier_status TEXT;
  v_verification_status TEXT;
  v_agreement_status TEXT;
  v_case_status TEXT;
  v_count INTEGER;
  v_signature TEXT;
BEGIN
  IF to_regclass('public.supplier_verification_cases') IS NULL
     OR to_regclass('public.supplier_onboarding_requests') IS NULL
     OR to_regclass('public.supplier_activity_events') IS NULL THEN
    RAISE EXCEPTION 'Supplier governance foundation tables are missing';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_supplier_onboarding_atomic(uuid,text,uuid,text,text,text,text,text,text,text,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Supplier onboarding RPC privileges failed: %',v_signature;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure(v_signature) AND p.prosecdef
        AND array_to_string(p.proconfig,',') LIKE '%search_path=""%'
    ) THEN
      RAISE EXCEPTION 'Supplier onboarding RPC must use SECURITY DEFINER and empty search_path';
    END IF;
  END LOOP;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_verification_cases'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_onboarding_requests'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_activity_events'::regclass) THEN
    RAISE EXCEPTION 'Supplier governance tables must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.supplier_verification_cases','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_verification_cases','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon','public.supplier_onboarding_requests','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_onboarding_requests','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon','public.supplier_activity_events','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_activity_events','SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Supplier governance records are exposed to browser roles';
  END IF;

  IF NOT has_table_privilege('service_role','public.suppliers','SELECT')
     OR has_table_privilege('service_role','public.suppliers','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_members','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_product_offers','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_product_submissions','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_product_price_history','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Supplier commercial tables must not permit direct service-role writes';
  END IF;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES (v_admin,'authenticated','authenticated','supplier-onboarding-smoke-'||v_admin::text||'@example.invalid','not-a-login',now());

  SELECT supplier_id,verification_case_id,created
    INTO v_supplier,v_case,v_created
  FROM public.create_supplier_onboarding_atomic(
    v_admin,'super_admin',v_key,repeat('a',64),
    'Supplier Governance Smoke Limited','Supplier Smoke','distributor','NG',
    'supplier-smoke-'||v_admin::text||'@example.invalid','+2348000000000',
    'https://supplier.example.invalid','1 Private Procurement Road','supplier-onboarding-smoke'
  );

  IF v_created IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'First supplier onboarding request must create a supplier and case';
  END IF;

  SELECT supplier_id,verification_case_id,created
    INTO v_supplier_replay,v_case_replay,v_created
  FROM public.create_supplier_onboarding_atomic(
    v_admin,'super_admin',v_key,repeat('a',64),
    'Supplier Governance Smoke Limited','Supplier Smoke','distributor','NG',
    'supplier-smoke-'||v_admin::text||'@example.invalid','+2348000000000',
    'https://supplier.example.invalid','1 Private Procurement Road','supplier-onboarding-smoke-replay'
  );

  IF v_supplier_replay<>v_supplier OR v_case_replay<>v_case OR v_created IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Supplier onboarding retry must return the original supplier and case';
  END IF;

  SELECT supplier_status,verification_status,agreement_status
    INTO v_supplier_status,v_verification_status,v_agreement_status
  FROM public.suppliers WHERE id=v_supplier;
  SELECT case_status INTO v_case_status FROM public.supplier_verification_cases WHERE id=v_case;

  IF v_supplier_status<>'pending' OR v_verification_status<>'pending'
     OR v_agreement_status<>'not_signed' OR v_case_status<>'opened' THEN
    RAISE EXCEPTION 'Supplier onboarding must never verify, contract or activate a supplier';
  END IF;

  SELECT count(*) INTO v_count FROM public.supplier_activity_events WHERE supplier_id=v_supplier;
  IF v_count<>2 THEN
    RAISE EXCEPTION 'Expected supplier creation and verification case events, found %',v_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.administrative_activity_logs
    WHERE target_type='supplier' AND target_id=v_supplier::text
      AND module_name='supplier_governance' AND activity_type='create'
  ) THEN
    RAISE EXCEPTION 'Supplier onboarding must append the central admin audit event';
  END IF;

  BEGIN
    UPDATE public.supplier_activity_events SET details='{}'::jsonb WHERE supplier_id=v_supplier;
    RAISE EXCEPTION 'Supplier activity events must reject updates';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM='Supplier activity events must reject updates' THEN RAISE; END IF;
  END;
END;
$$;
