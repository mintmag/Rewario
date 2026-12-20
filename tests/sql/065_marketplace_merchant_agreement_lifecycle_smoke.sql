DO $$
DECLARE
  v_issuer UUID := gen_random_uuid();
  v_checker UUID := gen_random_uuid();
  v_onboarding_key UUID := gen_random_uuid();
  v_merchant UUID;
  v_case UUID;
  v_issued_key UUID := gen_random_uuid();
  v_issued_session UUID;
  v_issued_session_retry UUID;
  v_issued_created BOOLEAN;
  v_issued_retry_created BOOLEAN;
  v_signed_key UUID := gen_random_uuid();
  v_signed_session UUID;
  v_agreement UUID;
  v_agreement_ref TEXT;
  v_agreement_status TEXT;
  v_merchant_agreement_status TEXT;
  v_merchant_status TEXT;
  v_result_agreement UUID;
  v_new_issued_session UUID;
  v_new_agreement UUID;
  v_new_agreement_ref TEXT;
  v_new_status TEXT;
  v_path TEXT;
  v_path_retry TEXT;
  v_audit_count INTEGER;
  v_future TIMESTAMPTZ := now() + interval '30 days';
BEGIN
  IF to_regclass('public.marketplace_merchant_agreements') IS NULL
     OR to_regclass('public.marketplace_merchant_agreement_upload_sessions') IS NULL THEN
    RAISE EXCEPTION 'Merchant agreement lifecycle tables are missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_agreements'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_agreement_upload_sessions'::regclass) THEN
    RAISE EXCEPTION 'Merchant agreement tables must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.marketplace_merchant_agreements','SELECT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_agreements','SELECT')
     OR has_table_privilege('anon','public.marketplace_merchant_agreement_upload_sessions','SELECT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_agreement_upload_sessions','SELECT') THEN
    RAISE EXCEPTION 'Client roles must not read private merchant agreements or upload sessions';
  END IF;

  IF NOT has_table_privilege('service_role','public.marketplace_merchant_agreements','SELECT')
     OR has_table_privilege('service_role','public.marketplace_merchant_agreements','INSERT')
     OR has_table_privilege('service_role','public.marketplace_merchant_agreements','UPDATE')
     OR NOT has_table_privilege('service_role','public.marketplace_merchant_agreement_upload_sessions','SELECT')
     OR has_table_privilege('service_role','public.marketplace_merchant_agreement_upload_sessions','INSERT')
     OR has_table_privilege('service_role','public.marketplace_merchant_agreement_upload_sessions','UPDATE')
     OR has_table_privilege('service_role','public.marketplace_merchants','UPDATE') THEN
    RAISE EXCEPTION 'Agreement and merchant writes must be restricted to audited atomic RPCs';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id='rewario-merchant-agreements-private'
      AND public IS FALSE
      AND file_size_limit=15728640
      AND allowed_mime_types = ARRAY['application/pdf']::text[]
  ) THEN
    RAISE EXCEPTION 'Merchant agreement bucket must be private, PDF-only and limited to 15 MB';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='storage' AND tablename='objects'
      AND (COALESCE(qual,'') || ' ' || COALESCE(with_check,'')) ILIKE '%rewario-merchant-agreements-private%'
      AND (roles @> ARRAY['anon'::name] OR roles @> ARRAY['authenticated'::name] OR roles @> ARRAY['public'::name])
  ) THEN
    RAISE EXCEPTION 'Private agreement documents must not be exposed through direct client Storage policies';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='manage_marketplace_agreements')
     OR NOT EXISTS (SELECT 1 FROM public.role_permissions WHERE role_key='marketplace_manager' AND permission_key='manage_marketplace_agreements')
     OR NOT EXISTS (SELECT 1 FROM public.role_permissions WHERE role_key='super_admin' AND permission_key='verify_marketplace_agreements')
     OR NOT EXISTS (SELECT 1 FROM public.role_permissions WHERE role_key='super_admin' AND permission_key='activate_marketplace_merchants')
     OR NOT EXISTS (SELECT 1 FROM public.role_permissions WHERE role_key='super_admin' AND permission_key='terminate_marketplace_agreements')
     OR EXISTS (
       SELECT 1 FROM public.role_permissions
       WHERE role_key <> 'super_admin'
         AND permission_key IN ('verify_marketplace_agreements','activate_marketplace_merchants','terminate_marketplace_agreements')
     ) THEN
    RAISE EXCEPTION 'Merchant agreement permissions are not separated safely';
  END IF;

  IF has_function_privilege('anon','public.create_marketplace_merchant_agreement_upload_session(uuid,uuid,text,uuid,text,uuid,text,text,text,bigint,text,text,text,text,text,boolean,date,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.activate_marketplace_merchant_atomic(uuid,text,uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.create_marketplace_merchant_agreement_upload_session(uuid,uuid,text,uuid,text,uuid,text,text,text,bigint,text,text,text,text,text,boolean,date,timestamp with time zone)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.activate_marketplace_merchant_atomic(uuid,text,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Agreement workflow RPCs must be restricted to service_role';
  END IF;

  IF (SELECT count(*) FROM pg_proc
      WHERE proname IN (
        'create_marketplace_merchant_agreement_upload_session',
        'complete_marketplace_merchant_agreement_upload',
        'verify_marketplace_merchant_signed_agreement',
        'activate_marketplace_merchant_atomic',
        'expire_marketplace_merchant_agreement_atomic',
        'terminate_marketplace_merchant_agreement_atomic'
      )
      AND prosecdef=TRUE
      AND array_to_string(proconfig, ',') LIKE '%search_path=""%') <> 6 THEN
    RAISE EXCEPTION 'All agreement lifecycle RPCs must be SECURITY DEFINER with empty search_path';
  END IF;

  INSERT INTO auth.users(id, aud, role, email, encrypted_password, email_confirmed_at)
  VALUES
    (v_issuer, 'authenticated', 'authenticated', 'merchant-agreement-issuer-' || v_issuer::text || '@example.invalid', 'not-a-login', now()),
    (v_checker, 'authenticated', 'authenticated', 'merchant-agreement-checker-' || v_checker::text || '@example.invalid', 'not-a-login', now());

  SELECT merchant_id, verification_case_id INTO v_merchant, v_case
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_issuer, 'super_admin', v_onboarding_key, repeat('a',64),
    'Agreement Lifecycle Smoke Limited', 'Agreement Lifecycle Smoke', 'https://agreement-smoke.example.invalid', 'merchant-agreement-smoke-onboard'
  );

  -- This synthetic verification state represents a separately checker-approved Stage 9.5.126 case.
  UPDATE public.marketplace_merchants SET verification_status='verified' WHERE id=v_merchant;

  v_path := 'merchant-agreements/' || v_merchant::text || '/issued_document/' || gen_random_uuid()::text || '.pdf';
  SELECT upload_session_id, created INTO v_issued_session, v_issued_created
  FROM public.create_marketplace_merchant_agreement_upload_session(
    v_issuer, v_issued_key, repeat('b',64), v_merchant, 'issued_document', NULL,
    '2026.1', 'NG-MERCHANT-PARTICIPATION-2026.1',
    'merchant-participation.pdf', 4096, repeat('c',64), v_path,
    NULL, NULL, NULL, FALSE, NULL, v_future
  );

  v_path_retry := 'merchant-agreements/' || v_merchant::text || '/issued_document/' || gen_random_uuid()::text || '.pdf';
  SELECT upload_session_id, created INTO v_issued_session_retry, v_issued_retry_created
  FROM public.create_marketplace_merchant_agreement_upload_session(
    v_issuer, v_issued_key, repeat('b',64), v_merchant, 'issued_document', NULL,
    '2026.1', 'NG-MERCHANT-PARTICIPATION-2026.1',
    'merchant-participation.pdf', 4096, repeat('c',64), v_path_retry,
    NULL, NULL, NULL, FALSE, NULL, v_future
  );

  IF v_issued_created IS DISTINCT FROM TRUE OR v_issued_retry_created IS DISTINCT FROM FALSE
     OR v_issued_session_retry IS DISTINCT FROM v_issued_session THEN
    RAISE EXCEPTION 'Agreement upload session must be idempotent';
  END IF;

  SELECT agreement_id, agreement_reference, agreement_status, created
  INTO v_agreement, v_agreement_ref, v_agreement_status, v_issued_created
  FROM public.complete_marketplace_merchant_agreement_upload(
    v_issuer, 'super_admin', v_issued_session, 'merchant-agreement-issue-smoke'
  );

  IF v_agreement_status <> 'issued'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'pending'
     OR (SELECT merchant_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'pending' THEN
    RAISE EXCEPTION 'Issuing an agreement must leave merchant account pending';
  END IF;

  BEGIN
    PERFORM * FROM public.activate_marketplace_merchant_atomic(
      v_checker, 'super_admin', v_merchant, 'merchant-agreement-activation-before-signature'
    );
    RAISE EXCEPTION 'Merchant unexpectedly activated before a signed agreement was verified';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  v_path := 'merchant-agreements/' || v_merchant::text || '/signed_copy/' || gen_random_uuid()::text || '.pdf';
  SELECT upload_session_id INTO v_signed_session
  FROM public.create_marketplace_merchant_agreement_upload_session(
    v_issuer, v_signed_key, repeat('d',64), v_merchant, 'signed_copy', v_agreement,
    NULL, NULL, 'signed-merchant-participation.pdf', 5120, repeat('e',64), v_path,
    'Authorised Signatory', 'Managing Director', 'signatory@example.invalid',
    TRUE, current_date, NULL
  );

  SELECT agreement_id, agreement_status INTO v_result_agreement, v_agreement_status
  FROM public.complete_marketplace_merchant_agreement_upload(
    v_issuer, 'super_admin', v_signed_session, 'merchant-agreement-signed-copy-smoke'
  );

  IF v_result_agreement <> v_agreement OR v_agreement_status <> 'signed_copy_received'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'pending' THEN
    RAISE EXCEPTION 'Receiving a signed copy must not mark it signed before independent verification';
  END IF;

  BEGIN
    PERFORM * FROM public.verify_marketplace_merchant_signed_agreement(
      v_issuer, 'super_admin', v_agreement, 'Issuer cannot independently verify their own agreement.', 'merchant-agreement-self-verify'
    );
    RAISE EXCEPTION 'Agreement issuer unexpectedly verified their own signed copy';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT agreement_status, merchant_agreement_status INTO v_agreement_status, v_merchant_agreement_status
  FROM public.verify_marketplace_merchant_signed_agreement(
    v_checker, 'super_admin', v_agreement, 'Independent checker verified the signed PDF and signatory authority.', 'merchant-agreement-checker-verify'
  );

  IF v_agreement_status <> 'signed' OR v_merchant_agreement_status <> 'signed'
     OR (SELECT merchant_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'pending' THEN
    RAISE EXCEPTION 'Signed agreement verification must not activate the merchant';
  END IF;

  BEGIN
    PERFORM * FROM public.activate_marketplace_merchant_atomic(
      v_issuer, 'super_admin', v_merchant, 'merchant-agreement-issuer-activate'
    );
    RAISE EXCEPTION 'Agreement issuer unexpectedly activated their own merchant';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT merchant_status INTO v_merchant_status
  FROM public.activate_marketplace_merchant_atomic(
    v_checker, 'super_admin', v_merchant, 'merchant-agreement-checker-activate'
  );

  IF v_merchant_status <> 'active' THEN
    RAISE EXCEPTION 'Merchant activation failed after verification and signed agreement gates';
  END IF;

  -- Expire the signed agreement after its issue date to prove expiry deactivates an active merchant.
  UPDATE public.marketplace_merchant_agreements
  SET issued_at=now()-interval '2 days', expires_at=now()-interval '1 day'
  WHERE id=v_agreement;

  SELECT agreement_status, merchant_status INTO v_agreement_status, v_merchant_status
  FROM public.expire_marketplace_merchant_agreement_atomic(
    v_issuer, 'super_admin', v_agreement, 'merchant-agreement-expire-smoke'
  );

  IF v_agreement_status <> 'expired' OR v_merchant_status <> 'inactive'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'expired' THEN
    RAISE EXCEPTION 'Agreement expiry must disable an active merchant';
  END IF;

  -- Renewal is permitted after expiry, but termination remains a separate privileged action.
  v_path := 'merchant-agreements/' || v_merchant::text || '/issued_document/' || gen_random_uuid()::text || '.pdf';
  SELECT upload_session_id INTO v_new_issued_session
  FROM public.create_marketplace_merchant_agreement_upload_session(
    v_issuer, gen_random_uuid(), repeat('f',64), v_merchant, 'issued_document', NULL,
    '2026.2', 'NG-MERCHANT-PARTICIPATION-2026.2',
    'merchant-participation-renewal.pdf', 4096, repeat('9',64), v_path,
    NULL, NULL, NULL, FALSE, NULL, v_future
  );
  SELECT agreement_id, agreement_reference, agreement_status INTO v_new_agreement, v_new_agreement_ref, v_new_status
  FROM public.complete_marketplace_merchant_agreement_upload(
    v_issuer, 'super_admin', v_new_issued_session, 'merchant-agreement-renewal-smoke'
  );

  IF v_new_status <> 'issued' THEN
    RAISE EXCEPTION 'A new agreement could not be issued after expiry';
  END IF;

  SELECT agreement_status, merchant_status INTO v_agreement_status, v_merchant_status
  FROM public.terminate_marketplace_merchant_agreement_atomic(
    v_checker, 'super_admin', v_new_agreement,
    'The agreement was terminated by the independent compliance reviewer.',
    'merchant-agreement-terminate-smoke'
  );

  IF v_agreement_status <> 'terminated' OR v_merchant_status <> 'terminated'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'terminated' THEN
    RAISE EXCEPTION 'Agreement termination must disable merchant activation';
  END IF;

  SELECT count(*) INTO v_audit_count
  FROM public.administrative_activity_logs
  WHERE module_name='merchant_governance'
    AND target_type IN ('merchant_agreement','merchant')
    AND target_id IN (v_agreement::text, v_new_agreement::text, v_merchant::text);
  IF v_audit_count < 6 THEN
    RAISE EXCEPTION 'Agreement issue, signature verification, activation, expiry and termination must be audited';
  END IF;
END $$;
