DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_reviewer UUID := gen_random_uuid();
  v_key UUID := gen_random_uuid();
  v_supplier UUID;
  v_case UUID;
  v_evidence UUID;
  v_session UUID;
  v_session_replay UUID;
  v_created BOOLEAN;
  v_status TEXT;
  v_case_status TEXT;
  v_count INTEGER;
  v_signature TEXT;
  v_path TEXT;
BEGIN
  IF to_regclass('public.supplier_verification_evidence') IS NULL
     OR to_regclass('public.supplier_verification_upload_sessions') IS NULL THEN
    RAISE EXCEPTION 'Supplier verification evidence tables are missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_verification_evidence'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_verification_upload_sessions'::regclass) THEN
    RAISE EXCEPTION 'Supplier evidence tables must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.supplier_verification_evidence','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_verification_evidence','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon','public.supplier_verification_upload_sessions','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.supplier_verification_upload_sessions','SELECT,INSERT,UPDATE,DELETE')
     OR NOT has_table_privilege('service_role','public.supplier_verification_evidence','SELECT')
     OR has_table_privilege('service_role','public.supplier_verification_evidence','INSERT,UPDATE,DELETE')
     OR NOT has_table_privilege('service_role','public.supplier_verification_upload_sessions','SELECT')
     OR has_table_privilege('service_role','public.supplier_verification_upload_sessions','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Supplier evidence metadata grants are too broad';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id='rewario-supplier-verification-private' AND public=FALSE
      AND file_size_limit=10485760
      AND allowed_mime_types @> ARRAY['application/pdf','image/jpeg','image/png','image/webp']::text[]
  ) THEN
    RAISE EXCEPTION 'Supplier evidence bucket must be private and constrained to allowed file types and 10 MB';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='storage' AND tablename='objects'
      AND policyname ILIKE '%supplier%verification%'
  ) THEN
    RAISE EXCEPTION 'Supplier evidence must not expose direct browser Storage policies';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_supplier_evidence_upload_session(uuid,uuid,text,uuid,text,text,text,bigint,text,text)',
    'public.complete_supplier_evidence_upload(uuid,text,uuid,text)',
    'public.review_supplier_verification_evidence(uuid,text,uuid,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Supplier evidence RPC privileges failed: %',v_signature;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure(v_signature) AND p.prosecdef
        AND array_to_string(p.proconfig,',') LIKE '%search_path=""%'
    ) THEN
      RAISE EXCEPTION 'Supplier evidence RPC must use SECURITY DEFINER and empty search_path: %',v_signature;
    END IF;
  END LOOP;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES
    (v_admin,'authenticated','authenticated','supplier-evidence-uploader-'||v_admin::text||'@example.invalid','not-a-login',now()),
    (v_reviewer,'authenticated','authenticated','supplier-evidence-reviewer-'||v_reviewer::text||'@example.invalid','not-a-login',now());

  SELECT supplier_id,verification_case_id
    INTO v_supplier,v_case
  FROM public.create_supplier_onboarding_atomic(
    v_admin,'super_admin',gen_random_uuid(),repeat('b',64),
    'Supplier Evidence Smoke Limited','Evidence Smoke','distributor','NG',
    'supplier-evidence-'||v_admin::text||'@example.invalid',NULL,NULL,NULL,'supplier-evidence-smoke'
  );

  v_path := 'supplier-verification/'||v_case::text||'/'||gen_random_uuid()::text;
  SELECT upload_session_id,created
    INTO v_session,v_created
  FROM public.create_supplier_evidence_upload_session(
    v_admin,v_key,repeat('c',64),v_case,'cac_certificate','cac-certificate.pdf',
    'application/pdf',12,repeat('d',64),v_path
  );

  IF v_created IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'First supplier evidence upload session must be created';
  END IF;

  -- An idempotent retry returns the same upload session and object path.
  SELECT upload_session_id,created INTO v_session_replay,v_created
  FROM public.create_supplier_evidence_upload_session(
    v_admin,v_key,repeat('c',64),v_case,'cac_certificate','cac-certificate.pdf',
    'application/pdf',12,repeat('d',64),v_path
  );
  IF v_session_replay<>v_session OR v_created IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Supplier evidence upload retry must return the original session';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.supplier_verification_upload_sessions
    WHERE id=v_session AND private_storage_object_path=v_path
      AND session_status='pending' AND uploaded_by_admin_user_id=v_admin
  ) THEN
    RAISE EXCEPTION 'Supplier evidence upload session metadata is incorrect';
  END IF;

  SELECT evidence_id,evidence_status,created
    INTO v_evidence,v_status,v_created
  FROM public.complete_supplier_evidence_upload(v_admin,'super_admin',v_session,'supplier-evidence-smoke');
  IF v_created IS DISTINCT FROM TRUE OR v_status<>'submitted' OR v_evidence IS NULL THEN
    RAISE EXCEPTION 'Supplier evidence upload must complete into submitted review state';
  END IF;

  SELECT case_status INTO v_case_status
  FROM public.supplier_verification_cases WHERE id=v_case;
  IF v_case_status<>'under_review' THEN
    RAISE EXCEPTION 'Evidence upload must move the case into under_review, found %',v_case_status;
  END IF;

  -- The uploader cannot review their own evidence.
  BEGIN
    PERFORM * FROM public.review_supplier_verification_evidence(
      v_admin,'super_admin',v_evidence,'accepted','self-review must fail','supplier-evidence-self-review'
    );
    RAISE EXCEPTION 'Evidence uploader must not be able to review their own evidence';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  SELECT evidence_status INTO v_status
  FROM public.review_supplier_verification_evidence(
    v_reviewer,'super_admin',v_evidence,'accepted','Document verified in isolated test.','supplier-evidence-review'
  );
  IF v_status<>'accepted' THEN
    RAISE EXCEPTION 'Independent evidence reviewer decision was not recorded';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.supplier_verification_evidence
    WHERE id=v_evidence AND uploaded_by_admin_user_id=v_admin
      AND reviewed_by_admin_user_id=v_reviewer AND reviewed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Supplier evidence reviewer identity and timestamps were not recorded';
  END IF;

  -- Accepting one evidence item does not verify or activate the supplier.
  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers
    WHERE id=v_supplier AND verification_status='pending'
      AND supplier_status='pending' AND agreement_status='not_signed'
  ) THEN
    RAISE EXCEPTION 'Evidence acceptance must not verify, contract or activate the supplier';
  END IF;

  SELECT count(*) INTO v_count
  FROM public.supplier_activity_events
  WHERE supplier_id=v_supplier
    AND event_type IN ('verification_evidence_uploaded','verification_evidence_reviewed');
  IF v_count<>2 THEN
    RAISE EXCEPTION 'Expected immutable upload and review supplier activity events, found %',v_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.administrative_activity_logs
    WHERE target_type='supplier_verification_evidence'
      AND target_id=v_evidence::text
      AND module_name='supplier_governance'
  ) THEN
    RAISE EXCEPTION 'Supplier evidence actions must be recorded in central admin audit log';
  END IF;

END;
$$;
