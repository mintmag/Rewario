DO $$
DECLARE
  v_maker UUID:=gen_random_uuid(); v_checker UUID:=gen_random_uuid();
  v_supplier UUID; v_case UUID; v_evidence UUID; v_proposal UUID;
  v_created BOOLEAN; v_status TEXT; v_verification_status TEXT; v_supplier_status TEXT; v_case_status TEXT;
  v_replay UUID; v_signature TEXT;
BEGIN
  IF to_regclass('public.supplier_verification_decision_proposals') IS NULL THEN
    RAISE EXCEPTION 'Supplier decision proposal table is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_verification_decision_proposals'::regclass)
     OR has_table_privilege('anon','public.supplier_verification_decision_proposals','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_verification_decision_proposals','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.supplier_verification_decision_proposals','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Supplier decision table RLS/grants are too broad';
  END IF;
  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_supplier_verification_decision_proposal(uuid,text,uuid,text,uuid,text,text,text,text)',
    'public.review_supplier_verification_decision_proposal(uuid,text,uuid,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE')
       OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(v_signature)
         AND prosecdef AND array_to_string(proconfig,',') LIKE '%search_path=""%') THEN
      RAISE EXCEPTION 'Supplier decision RPC security contract failed: %',v_signature;
    END IF;
  END LOOP;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES
    (v_maker,'authenticated','authenticated','supplier-decision-maker-'||v_maker||'@example.invalid','x',now()),
    (v_checker,'authenticated','authenticated','supplier-decision-checker-'||v_checker||'@example.invalid','x',now());

  SELECT supplier_id,verification_case_id INTO v_supplier,v_case
  FROM public.create_supplier_onboarding_atomic(v_maker,'super_admin',gen_random_uuid(),repeat('a',64),
    'Decision Smoke Supplier Limited','Decision Smoke','distributor','NG',
    'supplier-decision-'||v_maker||'@example.invalid',NULL,NULL,NULL,'supplier-decision-smoke');
  INSERT INTO public.supplier_verification_evidence(
    verification_case_id,evidence_type,evidence_status,private_storage_bucket,private_storage_object_path,
    original_file_name,mime_type,file_size_bytes,sha256_hex,uploaded_by_admin_user_id,
    reviewed_by_admin_user_id,reviewed_at
  ) VALUES(v_case,'cac_certificate','accepted','rewario-supplier-verification-private',
    'supplier-verification/'||v_case||'/'||gen_random_uuid(),'cac.pdf','application/pdf',20,repeat('b',64),
    v_maker,v_checker,now()) RETURNING id INTO v_evidence;
  UPDATE public.supplier_verification_cases SET case_status='under_review',submitted_at=now() WHERE id=v_case;

  SELECT proposal_id,proposal_status,created INTO v_proposal,v_status,v_created
  FROM public.create_supplier_verification_decision_proposal(v_maker,'super_admin',gen_random_uuid(),repeat('c',64),
    v_case,'verified','documents_satisfactory','The submitted legal identity and registration documents have been reviewed.');
  IF v_created IS DISTINCT FROM TRUE OR v_status<>'pending' THEN
    RAISE EXCEPTION 'Supplier verification proposal must start pending';
  END IF;
  SELECT proposal_id INTO v_replay FROM public.create_supplier_verification_decision_proposal(
    v_maker,'super_admin',(SELECT idempotency_key FROM public.supplier_verification_decision_proposals WHERE id=v_proposal),
    repeat('c',64),v_case,'verified','documents_satisfactory',
    'The submitted legal identity and registration documents have been reviewed.');
  IF v_replay<>v_proposal THEN RAISE EXCEPTION 'Supplier decision retry did not return original proposal'; END IF;

  -- Maker and case opener cannot approve their own proposal.
  BEGIN
    PERFORM * FROM public.review_supplier_verification_decision_proposal(v_maker,'super_admin',v_proposal,'approve',NULL,'self-check');
    RAISE EXCEPTION 'Supplier proposal maker must not approve own proposal';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL; END;

  SELECT proposal_status,case_status,verification_status,supplier_status
    INTO v_status,v_case_status,v_verification_status,v_supplier_status
  FROM public.review_supplier_verification_decision_proposal(v_checker,'super_admin',v_proposal,'approve',NULL,'independent-check');
  IF v_status<>'approved' OR v_case_status<>'verified' OR v_verification_status<>'verified' OR v_supplier_status<>'pending' THEN
    RAISE EXCEPTION 'Checker approval must verify supplier identity but must not activate supplier';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.suppliers WHERE id=v_supplier
    AND verification_status='verified' AND supplier_status='pending' AND agreement_status='not_signed') THEN
    RAISE EXCEPTION 'Supplier verification, agreement and activation states must remain separate';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.supplier_activity_events WHERE supplier_id=v_supplier
    AND event_type='verification_decided' AND target_id=v_case) THEN
    RAISE EXCEPTION 'Supplier verification decision activity event is missing';
  END IF;
END;
$$;
