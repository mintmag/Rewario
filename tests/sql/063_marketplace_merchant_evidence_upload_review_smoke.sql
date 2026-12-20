DO $$
DECLARE
  v_admin UUID := gen_random_uuid();
  v_reviewer UUID := gen_random_uuid();
  v_key UUID := gen_random_uuid();
  v_upload_key UUID := gen_random_uuid();
  v_path TEXT;
  v_path_retry TEXT;
  v_hash TEXT := repeat('a', 64);
  v_file_hash TEXT := repeat('b', 64);
  v_payload_hash TEXT := repeat('c', 64);
  v_merchant UUID;
  v_case UUID;
  v_session UUID;
  v_session_again UUID;
  v_evidence UUID;
  v_created BOOLEAN;
  v_created_again BOOLEAN;
  v_status TEXT;
  v_audit_count INTEGER;
  v_bucket_public BOOLEAN;
  v_bucket_limit BIGINT;
BEGIN
  IF to_regclass('public.marketplace_merchant_verification_upload_sessions') IS NULL THEN
    RAISE EXCEPTION 'Merchant evidence upload session table is missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_verification_upload_sessions'::regclass) THEN
    RAISE EXCEPTION 'Merchant evidence upload sessions must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.marketplace_merchant_verification_upload_sessions','SELECT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_verification_upload_sessions','SELECT')
     OR has_table_privilege('anon','public.marketplace_merchant_verification_upload_sessions','INSERT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_verification_upload_sessions','INSERT')
     OR has_table_privilege('anon','public.marketplace_merchant_verification_upload_sessions','UPDATE')
     OR has_table_privilege('authenticated','public.marketplace_merchant_verification_upload_sessions','UPDATE') THEN
    RAISE EXCEPTION 'Untrusted client roles must not access evidence upload sessions';
  END IF;

  IF NOT has_table_privilege('service_role','public.marketplace_merchant_verification_upload_sessions','SELECT')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_upload_sessions','INSERT')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_upload_sessions','UPDATE')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_upload_sessions','DELETE') THEN
    RAISE EXCEPTION 'Evidence upload session writes must be available only through atomic RPCs';
  END IF;

  SELECT public, file_size_limit INTO v_bucket_public, v_bucket_limit
  FROM storage.buckets WHERE id='rewario-merchant-verification-private';
  IF NOT FOUND OR v_bucket_public IS DISTINCT FROM FALSE OR v_bucket_limit <> 10485760 THEN
    RAISE EXCEPTION 'Merchant verification storage bucket must be private and limited to 10 MB';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id='rewario-merchant-verification-private'
      AND allowed_mime_types @> ARRAY['application/pdf','image/jpeg','image/png','image/webp']::text[]
  ) THEN
    RAISE EXCEPTION 'Merchant verification storage bucket MIME allowlist is incomplete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='storage' AND tablename='objects'
      AND (roles @> ARRAY['anon'::name] OR roles @> ARRAY['authenticated'::name] OR roles @> ARRAY['public'::name])
  ) THEN
    RAISE EXCEPTION 'Storage object policies must not grant direct client access to private merchant evidence';
  END IF;

  IF has_function_privilege('anon','public.create_marketplace_merchant_evidence_upload_session(uuid,uuid,text,uuid,text,text,text,bigint,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.complete_marketplace_merchant_evidence_upload(uuid,text,uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.review_marketplace_merchant_verification_evidence(uuid,text,uuid,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.review_marketplace_merchant_verification_evidence(uuid,text,uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Evidence workflow RPCs must be restricted to service_role';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname='review_marketplace_merchant_verification_evidence'
      AND prosecdef=TRUE AND array_to_string(proconfig, ',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Evidence review RPC must be SECURITY DEFINER with an empty search_path';
  END IF;

  INSERT INTO auth.users(id, aud, role, email, encrypted_password, email_confirmed_at)
  VALUES
    (v_admin, 'authenticated', 'authenticated', 'merchant-evidence-uploader-' || v_admin::text || '@example.invalid', 'not-a-login', now()),
    (v_reviewer, 'authenticated', 'authenticated', 'merchant-evidence-reviewer-' || v_reviewer::text || '@example.invalid', 'not-a-login', now());

  SELECT merchant_id, verification_case_id INTO v_merchant, v_case
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_admin, 'super_admin', v_key, v_hash,
    'Evidence Smoke Retail Limited', 'Evidence Smoke Retail', 'https://example.invalid', 'merchant-evidence-smoke'
  );

  v_path := 'merchant-verification/' || v_case::text || '/' || gen_random_uuid()::text;

  SELECT upload_session_id, created INTO v_session, v_created
  FROM public.create_marketplace_merchant_evidence_upload_session(
    v_admin, v_upload_key, v_payload_hash, v_case, 'cac_certificate',
    'cac-certificate.pdf', 'application/pdf', 1024, v_file_hash, v_path
  );
  IF v_created IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'A new evidence upload session must be marked created';
  END IF;

  v_path_retry := 'merchant-verification/' || v_case::text || '/' || gen_random_uuid()::text;
  SELECT upload_session_id, created INTO v_session_again, v_created_again
  FROM public.create_marketplace_merchant_evidence_upload_session(
    v_admin, v_upload_key, v_payload_hash, v_case, 'cac_certificate',
    'cac-certificate.pdf', 'application/pdf', 1024, v_file_hash, v_path_retry
  );
  IF v_created_again IS DISTINCT FROM FALSE OR v_session_again IS DISTINCT FROM v_session THEN
    RAISE EXCEPTION 'Evidence upload retries must return the original session exactly once';
  END IF;

  -- Complete the session using the trusted database RPC. The HTTP Edge Function
  -- independently verifies the actual object bytes and SHA-256 before calling it.
  SELECT evidence_id, evidence_status INTO v_evidence, v_status
  FROM public.complete_marketplace_merchant_evidence_upload(
    v_admin, 'super_admin', v_session, 'merchant-evidence-smoke'
  );
  IF v_status <> 'submitted' OR v_evidence IS NULL THEN
    RAISE EXCEPTION 'Evidence completion did not create a submitted evidence record';
  END IF;

  BEGIN
    PERFORM * FROM public.review_marketplace_merchant_verification_evidence(
      v_admin, 'super_admin', v_evidence, 'accepted', 'self-review must fail', 'merchant-evidence-self-review'
    );
    RAISE EXCEPTION 'Evidence uploader unexpectedly reviewed their own document';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT evidence_status INTO v_status
  FROM public.review_marketplace_merchant_verification_evidence(
    v_reviewer, 'super_admin', v_evidence, 'accepted', 'Document reviewed in CI smoke test.', 'merchant-evidence-review'
  );

  IF v_status <> 'accepted' THEN
    RAISE EXCEPTION 'Evidence review decision was not persisted';
  END IF;

  IF (SELECT case_status FROM public.marketplace_merchant_verification_cases WHERE id=v_case) <> 'under_review' THEN
    RAISE EXCEPTION 'Accepting evidence must not automatically approve or activate the merchant';
  END IF;

  SELECT count(*) INTO v_audit_count
  FROM public.administrative_activity_logs
  WHERE target_type='merchant_verification_evidence' AND target_id=v_evidence::text
    AND module_name='merchant_governance' AND activity_type IN ('create','update');
  IF v_audit_count <> 2 THEN
    RAISE EXCEPTION 'Evidence upload and review must each produce an administrative audit event';
  END IF;
END $$;
