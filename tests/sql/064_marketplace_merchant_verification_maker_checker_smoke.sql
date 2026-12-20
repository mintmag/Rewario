DO $$
DECLARE
  v_maker UUID := gen_random_uuid();
  v_checker UUID := gen_random_uuid();
  v_onboarding_key UUID := gen_random_uuid();
  v_onboarding_key_two UUID := gen_random_uuid();
  v_case UUID;
  v_case_two UUID;
  v_merchant UUID;
  v_merchant_two UUID;
  v_proposal UUID;
  v_proposal_retry UUID;
  v_proposal_return UUID;
  v_proposal_after_return UUID;
  v_reference TEXT;
  v_status TEXT;
  v_created BOOLEAN;
  v_created_retry BOOLEAN;
  v_payload_hash TEXT := repeat('a', 64);
  v_payload_hash_two TEXT := repeat('b', 64);
  v_proposal_hash TEXT := repeat('c', 64);
  v_proposal_hash_two TEXT := repeat('d', 64);
  v_audit_count INTEGER;
BEGIN
  IF to_regclass('public.marketplace_merchant_verification_decision_proposals') IS NULL THEN
    RAISE EXCEPTION 'Merchant verification decision proposal table is missing';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_verification_decision_proposals'::regclass) THEN
    RAISE EXCEPTION 'Merchant decision proposals must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.marketplace_merchant_verification_decision_proposals','SELECT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_verification_decision_proposals','SELECT')
     OR has_table_privilege('anon','public.marketplace_merchant_verification_decision_proposals','INSERT')
     OR has_table_privilege('authenticated','public.marketplace_merchant_verification_decision_proposals','INSERT') THEN
    RAISE EXCEPTION 'Client roles must not access private verification decision proposals';
  END IF;

  IF NOT has_table_privilege('service_role','public.marketplace_merchant_verification_decision_proposals','SELECT')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_decision_proposals','INSERT')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_decision_proposals','UPDATE')
     OR has_table_privilege('service_role','public.marketplace_merchant_verification_decision_proposals','DELETE') THEN
    RAISE EXCEPTION 'Decision proposal writes must be available only through atomic RPCs';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='propose_marketplace_verification_decisions')
     OR NOT EXISTS (
       SELECT 1 FROM public.role_permissions
       WHERE role_key='marketplace_manager'
         AND permission_key='propose_marketplace_verification_decisions'
     )
     OR NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='approve_marketplace_verification_decisions')
     OR NOT EXISTS (
       SELECT 1 FROM public.role_permissions
       WHERE role_key='super_admin'
         AND permission_key='approve_marketplace_verification_decisions'
     )
     OR EXISTS (
       SELECT 1 FROM public.role_permissions
       WHERE role_key <> 'super_admin'
         AND permission_key='approve_marketplace_verification_decisions'
     ) THEN
    RAISE EXCEPTION 'Merchant verification maker/checker permissions are not seeded safely';
  END IF;

  IF has_function_privilege('anon','public.create_marketplace_merchant_verification_decision_proposal(uuid,text,uuid,text,uuid,text,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.review_marketplace_merchant_verification_decision_proposal(uuid,text,uuid,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.create_marketplace_merchant_verification_decision_proposal(uuid,text,uuid,text,uuid,text,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.review_marketplace_merchant_verification_decision_proposal(uuid,text,uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Decision RPC execution must be restricted to service_role';
  END IF;

  IF (SELECT count(*) FROM pg_proc
      WHERE proname IN (
        'create_marketplace_merchant_verification_decision_proposal',
        'review_marketplace_merchant_verification_decision_proposal'
      )
      AND prosecdef=TRUE
      AND array_to_string(proconfig, ',') LIKE '%search_path=""%') <> 2 THEN
    RAISE EXCEPTION 'Decision RPCs must be SECURITY DEFINER with an empty search_path';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public'
      AND indexname='marketplace_merchant_one_pending_decision_per_case_idx'
      AND indexdef ILIKE '%WHERE (proposal_status = ''pending''%'
  ) THEN
    RAISE EXCEPTION 'Only one pending decision proposal may exist per case';
  END IF;

  INSERT INTO auth.users(id, aud, role, email, encrypted_password, email_confirmed_at)
  VALUES
    (v_maker, 'authenticated', 'authenticated', 'merchant-decision-maker-' || v_maker::text || '@example.invalid', 'not-a-login', now()),
    (v_checker, 'authenticated', 'authenticated', 'merchant-decision-checker-' || v_checker::text || '@example.invalid', 'not-a-login', now());

  SELECT merchant_id, verification_case_id INTO v_merchant, v_case
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_maker, 'super_admin', v_onboarding_key, v_payload_hash,
    'Maker Checker Approved Retail Limited', 'Maker Checker Approved Retail', 'https://approved.example.invalid', 'merchant-decision-smoke-approved'
  );

  UPDATE public.marketplace_merchant_verification_cases
  SET case_status='under_review'
  WHERE id=v_case;

  INSERT INTO public.marketplace_merchant_verification_evidence(
    verification_case_id, evidence_type, evidence_status, private_storage_bucket,
    private_storage_object_path, original_file_name, mime_type, file_size_bytes,
    sha256_hex, uploaded_by_admin_user_id, reviewed_by_admin_user_id, reviewed_at
  ) VALUES (
    v_case, 'cac_certificate', 'accepted', 'rewario-merchant-verification-private',
    'merchant-verification/' || v_case::text || '/' || gen_random_uuid()::text,
    'cac.pdf', 'application/pdf', 1024, repeat('e',64), v_maker, v_checker, now()
  );

  SELECT proposal_id, proposal_reference, proposal_status, created
  INTO v_proposal, v_reference, v_status, v_created
  FROM public.create_marketplace_merchant_verification_decision_proposal(
    v_maker, 'super_admin', gen_random_uuid(), v_proposal_hash, v_case,
    'verified', 'documents_satisfactory',
    'Legal identity and business registration evidence were reviewed and found satisfactory.',
    'merchant-decision-smoke-propose'
  );

  -- Reuse the same idempotency key and canonical request on a retry.
  SELECT proposal_id, proposal_status, created
  INTO v_proposal_retry, v_status, v_created_retry
  FROM public.create_marketplace_merchant_verification_decision_proposal(
    v_maker, 'super_admin',
    (SELECT idempotency_key FROM public.marketplace_merchant_verification_decision_proposals WHERE id=v_proposal),
    v_proposal_hash, v_case, 'verified', 'documents_satisfactory',
    'Legal identity and business registration evidence were reviewed and found satisfactory.',
    'merchant-decision-smoke-retry'
  );

  IF v_created IS DISTINCT FROM TRUE OR v_created_retry IS DISTINCT FROM FALSE
     OR v_proposal_retry IS DISTINCT FROM v_proposal OR v_status <> 'pending' THEN
    RAISE EXCEPTION 'Decision proposal retries must return the original proposal exactly once';
  END IF;

  BEGIN
    PERFORM * FROM public.review_marketplace_merchant_verification_decision_proposal(
      v_maker, 'super_admin', v_proposal, 'approve', NULL, 'merchant-decision-self-approval'
    );
    RAISE EXCEPTION 'A proposal maker unexpectedly approved their own decision';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT proposal_status INTO v_status
  FROM public.review_marketplace_merchant_verification_decision_proposal(
    v_checker, 'super_admin', v_proposal, 'approve', 'Independent verification checker approval.', 'merchant-decision-checker-approve'
  );

  IF v_status <> 'approved'
     OR (SELECT case_status FROM public.marketplace_merchant_verification_cases WHERE id=v_case) <> 'approved'
     OR (SELECT verification_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'verified'
     OR (SELECT merchant_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'pending'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant) <> 'not_signed' THEN
    RAISE EXCEPTION 'Checker approval must verify the merchant without activating or signing an agreement';
  END IF;

  SELECT count(*) INTO v_audit_count
  FROM public.administrative_activity_logs
  WHERE target_type='merchant_verification_decision_proposal'
    AND target_id=v_proposal::text
    AND module_name='merchant_governance'
    AND activity_type IN ('create','approve');
  IF v_audit_count <> 2 THEN
    RAISE EXCEPTION 'Proposal and checker approval must each create an audit event';
  END IF;

  -- Idempotent retries after final approval must return the completed result,
  -- even though the case is no longer open for new proposals.
  SELECT proposal_id, proposal_status, created
  INTO v_proposal_retry, v_status, v_created_retry
  FROM public.create_marketplace_merchant_verification_decision_proposal(
    v_maker, 'super_admin',
    (SELECT idempotency_key FROM public.marketplace_merchant_verification_decision_proposals WHERE id=v_proposal),
    v_proposal_hash, v_case, 'verified', 'documents_satisfactory',
    'Legal identity and business registration evidence were reviewed and found satisfactory.',
    'merchant-decision-smoke-final-retry'
  );
  IF v_proposal_retry IS DISTINCT FROM v_proposal
     OR v_status <> 'approved'
     OR v_created_retry IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Completed decision proposal retries must return the final stored result';
  END IF;

  -- A returned rejection proposal must leave the merchant unchanged and permit a new proposal.
  SELECT merchant_id, verification_case_id INTO v_merchant_two, v_case_two
  FROM public.create_marketplace_merchant_onboarding_atomic(
    v_maker, 'super_admin', v_onboarding_key_two, v_payload_hash_two,
    'Maker Checker Returned Retail Limited', 'Maker Checker Returned Retail', 'https://returned.example.invalid', 'merchant-decision-smoke-return'
  );
  UPDATE public.marketplace_merchant_verification_cases SET case_status='under_review' WHERE id=v_case_two;

  SELECT proposal_id INTO v_proposal_return
  FROM public.create_marketplace_merchant_verification_decision_proposal(
    v_maker, 'super_admin', gen_random_uuid(), repeat('f',64), v_case_two,
    'rejected', 'duplicate_merchant',
    'The legal entity appears to duplicate an existing verified retail partner record.',
    'merchant-decision-return-propose'
  );

  SELECT proposal_status INTO v_status
  FROM public.review_marketplace_merchant_verification_decision_proposal(
    v_checker, 'super_admin', v_proposal_return, 'return',
    'Please provide the matching merchant reference and evidence for this comparison.',
    'merchant-decision-return'
  );

  IF v_status <> 'returned'
     OR (SELECT case_status FROM public.marketplace_merchant_verification_cases WHERE id=v_case_two) <> 'under_review'
     OR (SELECT verification_status FROM public.marketplace_merchants WHERE id=v_merchant_two) <> 'pending' THEN
    RAISE EXCEPTION 'Returning a proposal must not change the merchant verification state';
  END IF;

  SELECT proposal_id INTO v_proposal_after_return
  FROM public.create_marketplace_merchant_verification_decision_proposal(
    v_maker, 'super_admin', gen_random_uuid(), repeat('9',64), v_case_two,
    'rejected', 'duplicate_merchant',
    'The duplicate merchant identity was confirmed against the existing partner record.',
    'merchant-decision-repropose'
  );

  SELECT proposal_status INTO v_status
  FROM public.review_marketplace_merchant_verification_decision_proposal(
    v_checker, 'super_admin', v_proposal_after_return, 'approve',
    'Independent checker confirms the documented duplicate identity.',
    'merchant-decision-final-reject'
  );

  IF v_status <> 'approved'
     OR (SELECT case_status FROM public.marketplace_merchant_verification_cases WHERE id=v_case_two) <> 'rejected'
     OR (SELECT verification_status FROM public.marketplace_merchants WHERE id=v_merchant_two) <> 'rejected'
     OR (SELECT merchant_status FROM public.marketplace_merchants WHERE id=v_merchant_two) <> 'pending'
     OR (SELECT agreement_status FROM public.marketplace_merchants WHERE id=v_merchant_two) <> 'not_signed' THEN
    RAISE EXCEPTION 'Checker-approved rejection must reject verification without activating or signing';
  END IF;
END $$;
