-- Stage 9.5.125: private supplier verification evidence uploads and review.
BEGIN;

-- Verification evidence is deliberately kept in a dedicated private bucket.
-- No anon/authenticated storage.objects policy is created for this bucket.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'rewario-supplier-verification-private',
  'rewario-supplier-verification-private',
  FALSE,
  10485760,
  ARRAY['application/pdf','image/jpeg','image/png','image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE TABLE IF NOT EXISTS public.supplier_verification_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_case_id UUID NOT NULL REFERENCES public.supplier_verification_cases(id) ON DELETE RESTRICT,
  evidence_type TEXT NOT NULL CHECK (evidence_type IN ('cac_certificate','business_registration','tax_document','identity_document','address_proof','bank_account_confirmation','signed_agreement','other')),
  evidence_status TEXT NOT NULL DEFAULT 'submitted' CHECK (evidence_status IN ('submitted','accepted','rejected','superseded')),
  private_storage_bucket TEXT NOT NULL CHECK (private_storage_bucket = 'rewario-supplier-verification-private'),
  private_storage_object_path TEXT NOT NULL UNIQUE,
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64} (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  verification_case_id UUID NOT NULL
    REFERENCES public.supplier_verification_cases(id) ON DELETE RESTRICT,
  evidence_type TEXT NOT NULL CHECK (evidence_type IN (
    'cac_certificate','business_registration','tax_document','identity_document',
    'address_proof','bank_account_confirmation','signed_agreement','other'
  )),
  private_storage_bucket TEXT NOT NULL
    CHECK (private_storage_bucket = 'rewario-supplier-verification-private'),
  private_storage_object_path TEXT NOT NULL UNIQUE
    CHECK (
      private_storage_object_path ~ '^supplier-verification/[0-9a-f-]{36}/[0-9a-f-]{36}$'
      AND private_storage_object_path !~ '(^|/)\\.\\.(/|$)'
    ),
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  session_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (session_status IN ('pending','completed','expired','failed')),
  evidence_id UUID REFERENCES public.supplier_verification_evidence(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '20 minutes'),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_evidence_upload_completion_pair CHECK (
    (session_status = 'completed' AND evidence_id IS NOT NULL AND completed_at IS NOT NULL)
    OR (session_status <> 'completed' AND evidence_id IS NULL AND completed_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS marketplace_supplier_evidence_upload_expiry_idx
  ON public.supplier_verification_upload_sessions(expires_at)
  WHERE session_status = 'pending';

ALTER TABLE public.supplier_verification_upload_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_verification_upload_sessions
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.supplier_verification_upload_sessions
  TO service_role;

-- The Edge Function reads evidence metadata, but all writes must pass through
-- the atomic SECURITY DEFINER RPCs below. Keep direct service-role writes closed.
REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.marketplace_supplier_onboarding_requests,
  public.supplier_verification_cases,
  public.supplier_verification_evidence,
  public.supplier_verification_upload_sessions
FROM service_role;
GRANT SELECT ON TABLE
  public.marketplace_supplier_onboarding_requests,
  public.supplier_verification_cases,
  public.supplier_verification_evidence,
  public.supplier_verification_upload_sessions
TO service_role;

CREATE OR REPLACE FUNCTION public.create_supplier_evidence_upload_session(
  p_admin_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_verification_case_id UUID,
  p_evidence_type TEXT,
  p_original_file_name TEXT,
  p_mime_type TEXT,
  p_file_size_bytes BIGINT,
  p_sha256_hex TEXT,
  p_storage_object_path TEXT
)
RETURNS TABLE(
  upload_session_id UUID,
  storage_bucket TEXT,
  storage_object_path TEXT,
  session_status TEXT,
  evidence_id UUID,
  created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.supplier_verification_upload_sessions%ROWTYPE;
  v_case_status TEXT;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_verification_case_id IS NULL
     OR p_evidence_type NOT IN (
       'cac_certificate','business_registration','tax_document','identity_document',
       'address_proof','bank_account_confirmation','signed_agreement','other'
     )
     OR p_original_file_name IS NULL OR length(trim(p_original_file_name)) NOT BETWEEN 1 AND 180
     OR p_mime_type NOT IN ('application/pdf','image/jpeg','image/png','image/webp')
     OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_storage_object_path IS NULL
     OR p_storage_object_path !~ ('^supplier-verification/' || p_verification_case_id::text || '/[0-9a-f-]{36}$')
     OR p_storage_object_path ~ '(^|/)\\.\\.(/|$)'
  THEN
    RAISE EXCEPTION 'Invalid supplier evidence upload request.' USING ERRCODE = '22023';
  END IF;

  SELECT case_status INTO v_case_status
  FROM public.supplier_verification_cases
  WHERE id = p_verification_case_id
  FOR UPDATE;

  IF NOT FOUND OR v_case_status NOT IN ('opened','submitted','under_review') THEN
    RAISE EXCEPTION 'Verification case is not accepting evidence.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_verification_upload_sessions(
    idempotency_key, payload_hash, verification_case_id, evidence_type,
    private_storage_bucket, private_storage_object_path, original_file_name,
    mime_type, file_size_bytes, sha256_hex, uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key, p_payload_hash, p_verification_case_id, p_evidence_type,
    'rewario-supplier-verification-private', p_storage_object_path,
    trim(p_original_file_name), p_mime_type, p_file_size_bytes, p_sha256_hex,
    p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_session
  FROM public.supplier_verification_upload_sessions
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.payload_hash <> p_payload_hash THEN
    RAISE EXCEPTION 'Evidence upload idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT
    v_session.id, v_session.private_storage_bucket, v_session.private_storage_object_path,
    v_session.session_status, v_session.evidence_id, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_evidence_upload(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_upload_session_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(evidence_id UUID, evidence_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.supplier_verification_upload_sessions%ROWTYPE;
  v_case public.supplier_verification_cases%ROWTYPE;
  v_case_id UUID;
  v_evidence public.supplier_verification_evidence%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_upload_session_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid evidence upload completion request.' USING ERRCODE = '22023';
  END IF;

  -- Lock the case before the upload session. Session creation uses the same
  -- lock order, preventing a case/session deadlock during concurrent retries.
  SELECT verification_case_id INTO v_case_id
  FROM public.supplier_verification_upload_sessions
  WHERE id = p_upload_session_id
    AND uploaded_by_admin_user_id = p_admin_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Evidence upload session was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_case
  FROM public.supplier_verification_cases
  WHERE id = v_case_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification case was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session
  FROM public.supplier_verification_upload_sessions
  WHERE id = p_upload_session_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.verification_case_id <> v_case.id THEN
    RAISE EXCEPTION 'Evidence upload session was not found.' USING ERRCODE = '22023';
  END IF;

  IF v_session.session_status = 'completed' AND v_session.evidence_id IS NOT NULL THEN
    SELECT * INTO v_evidence
    FROM public.supplier_verification_evidence
    WHERE id = v_session.evidence_id;
    RETURN QUERY SELECT v_session.evidence_id, v_evidence.evidence_status, FALSE;
    RETURN;
  END IF;

  IF v_session.session_status <> 'pending' OR v_session.expires_at <= now() THEN
    RAISE EXCEPTION 'Evidence upload session has expired or is no longer active.' USING ERRCODE = '22023';
  END IF;

  IF v_case.case_status NOT IN ('opened','submitted','under_review') THEN
    RAISE EXCEPTION 'Verification case is not accepting evidence.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_verification_evidence(
    verification_case_id, evidence_type, evidence_status, private_storage_bucket,
    private_storage_object_path, original_file_name, mime_type, file_size_bytes,
    sha256_hex, uploaded_by_admin_user_id
  ) VALUES (
    v_session.verification_case_id, v_session.evidence_type, 'submitted',
    v_session.private_storage_bucket, v_session.private_storage_object_path,
    v_session.original_file_name, v_session.mime_type, v_session.file_size_bytes,
    v_session.sha256_hex, p_admin_user_id
  ) RETURNING * INTO v_evidence;

  UPDATE public.supplier_verification_upload_sessions
  SET session_status = 'completed', evidence_id = v_evidence.id, completed_at = now()
  WHERE id = v_session.id;

  UPDATE public.supplier_verification_cases
  SET case_status = 'under_review',
      submitted_at = COALESCE(submitted_at, now()),
      updated_at = now()
  WHERE id = v_case.id;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create', 'supplier_governance', 'supplier_verification_evidence',
    v_evidence.id::text, FALSE, NULL,
    'Uploaded supplier verification evidence to private storage.',
    NULL,
    jsonb_build_object(
      'verification_case_id', v_case.id,
      'evidence_type', v_evidence.evidence_type,
      'mime_type', v_evidence.mime_type,
      'file_size_bytes', v_evidence.file_size_bytes
    ),
    p_request_id, NULL,
    jsonb_build_object('upload_session_id', v_session.id)
  );

  RETURN QUERY SELECT v_evidence.id, v_evidence.evidence_status, TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_verification_evidence(
  p_reviewer_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_evidence_id UUID,
  p_decision TEXT,
  p_review_note TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(evidence_id UUID, evidence_status TEXT, verification_case_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_evidence public.supplier_verification_evidence%ROWTYPE;
  v_case public.supplier_verification_cases%ROWTYPE;
BEGIN
  IF p_reviewer_admin_user_id IS NULL OR p_evidence_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_decision NOT IN ('accepted','rejected')
     OR (p_review_note IS NOT NULL AND length(p_review_note) > 1000) THEN
    RAISE EXCEPTION 'Invalid evidence review request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_evidence
  FROM public.supplier_verification_evidence
  WHERE id = p_evidence_id
  FOR UPDATE;

  IF NOT FOUND OR v_evidence.evidence_status <> 'submitted' THEN
    RAISE EXCEPTION 'Evidence is not available for review.' USING ERRCODE = '22023';
  END IF;

  IF v_evidence.uploaded_by_admin_user_id = p_reviewer_admin_user_id THEN
    RAISE EXCEPTION 'The evidence uploader cannot review the same evidence.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_case
  FROM public.supplier_verification_cases
  WHERE id = v_evidence.verification_case_id
  FOR UPDATE;

  IF NOT FOUND OR v_case.case_status IN ('verified','rejected','closed') THEN
    RAISE EXCEPTION 'Verification case is closed to evidence review.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.supplier_verification_evidence
  SET evidence_status = p_decision,
      reviewed_by_admin_user_id = p_reviewer_admin_user_id,
      review_note = NULLIF(trim(p_review_note), ''),
      reviewed_at = now()
  WHERE id = p_evidence_id
  RETURNING * INTO v_evidence;

  UPDATE public.supplier_verification_cases
  SET case_status = CASE WHEN p_decision = 'rejected' THEN 'opened' ELSE 'under_review' END,
      updated_at = now()
  WHERE id = v_case.id;

  PERFORM public.record_admin_activity(
    p_reviewer_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'supplier_governance', 'supplier_verification_evidence',
    v_evidence.id::text, FALSE, NULL,
    'Reviewed supplier verification evidence.',
    NULL,
    jsonb_build_object(
      'verification_case_id', v_case.id,
      'decision', p_decision,
      'review_note_present', (NULLIF(trim(p_review_note), '') IS NOT NULL)
    ),
    p_request_id, NULL,
    jsonb_build_object('uploader_id', v_evidence.uploaded_by_admin_user_id)
  );

  RETURN QUERY SELECT v_evidence.id, v_evidence.evidence_status, v_evidence.verification_case_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_evidence_upload_session(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_supplier_evidence_upload_session(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_verification_upload_sessions IS
'Short-lived, idempotent server-managed sessions for private supplier evidence uploads. No signed URLs or storage paths are exposed to customer clients.';
COMMENT ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT) IS
'Atomically finalizes verified evidence metadata, moves the case into review, and records an append-only admin audit event.';
COMMENT ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT) IS
'Records an audited evidence decision. The uploader cannot review their own evidence; this does not approve or activate a supplier.';

COMMIT;
),
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  CHECK ((evidence_status IN ('accepted','rejected') AND reviewed_by_admin_user_id IS NOT NULL AND reviewed_at IS NOT NULL)
      OR (evidence_status IN ('submitted','superseded') AND reviewed_by_admin_user_id IS NULL AND reviewed_at IS NULL))
);

CREATE TABLE IF NOT EXISTS public.supplier_verification_upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  verification_case_id UUID NOT NULL
    REFERENCES public.supplier_verification_cases(id) ON DELETE RESTRICT,
  evidence_type TEXT NOT NULL CHECK (evidence_type IN (
    'cac_certificate','business_registration','tax_document','identity_document',
    'address_proof','bank_account_confirmation','signed_agreement','other'
  )),
  private_storage_bucket TEXT NOT NULL
    CHECK (private_storage_bucket = 'rewario-supplier-verification-private'),
  private_storage_object_path TEXT NOT NULL UNIQUE
    CHECK (
      private_storage_object_path ~ '^supplier-verification/[0-9a-f-]{36}/[0-9a-f-]{36}$'
      AND private_storage_object_path !~ '(^|/)\\.\\.(/|$)'
    ),
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  session_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (session_status IN ('pending','completed','expired','failed')),
  evidence_id UUID REFERENCES public.supplier_verification_evidence(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '20 minutes'),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_evidence_upload_completion_pair CHECK (
    (session_status = 'completed' AND evidence_id IS NOT NULL AND completed_at IS NOT NULL)
    OR (session_status <> 'completed' AND evidence_id IS NULL AND completed_at IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS marketplace_supplier_evidence_upload_expiry_idx
  ON public.supplier_verification_upload_sessions(expires_at)
  WHERE session_status = 'pending';

ALTER TABLE public.supplier_verification_upload_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_verification_upload_sessions
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.supplier_verification_upload_sessions
  TO service_role;

-- The Edge Function reads evidence metadata, but all writes must pass through
-- the atomic SECURITY DEFINER RPCs below. Keep direct service-role writes closed.
REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.marketplace_supplier_onboarding_requests,
  public.supplier_verification_cases,
  public.supplier_verification_evidence,
  public.supplier_verification_upload_sessions
FROM service_role;
GRANT SELECT ON TABLE
  public.marketplace_supplier_onboarding_requests,
  public.supplier_verification_cases,
  public.supplier_verification_evidence,
  public.supplier_verification_upload_sessions
TO service_role;

CREATE OR REPLACE FUNCTION public.create_supplier_evidence_upload_session(
  p_admin_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_verification_case_id UUID,
  p_evidence_type TEXT,
  p_original_file_name TEXT,
  p_mime_type TEXT,
  p_file_size_bytes BIGINT,
  p_sha256_hex TEXT,
  p_storage_object_path TEXT
)
RETURNS TABLE(
  upload_session_id UUID,
  storage_bucket TEXT,
  storage_object_path TEXT,
  session_status TEXT,
  evidence_id UUID,
  created BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.supplier_verification_upload_sessions%ROWTYPE;
  v_case_status TEXT;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_verification_case_id IS NULL
     OR p_evidence_type NOT IN (
       'cac_certificate','business_registration','tax_document','identity_document',
       'address_proof','bank_account_confirmation','signed_agreement','other'
     )
     OR p_original_file_name IS NULL OR length(trim(p_original_file_name)) NOT BETWEEN 1 AND 180
     OR p_mime_type NOT IN ('application/pdf','image/jpeg','image/png','image/webp')
     OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_storage_object_path IS NULL
     OR p_storage_object_path !~ ('^supplier-verification/' || p_verification_case_id::text || '/[0-9a-f-]{36}$')
     OR p_storage_object_path ~ '(^|/)\\.\\.(/|$)'
  THEN
    RAISE EXCEPTION 'Invalid supplier evidence upload request.' USING ERRCODE = '22023';
  END IF;

  SELECT case_status INTO v_case_status
  FROM public.supplier_verification_cases
  WHERE id = p_verification_case_id
  FOR UPDATE;

  IF NOT FOUND OR v_case_status NOT IN ('opened','submitted','under_review') THEN
    RAISE EXCEPTION 'Verification case is not accepting evidence.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_verification_upload_sessions(
    idempotency_key, payload_hash, verification_case_id, evidence_type,
    private_storage_bucket, private_storage_object_path, original_file_name,
    mime_type, file_size_bytes, sha256_hex, uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key, p_payload_hash, p_verification_case_id, p_evidence_type,
    'rewario-supplier-verification-private', p_storage_object_path,
    trim(p_original_file_name), p_mime_type, p_file_size_bytes, p_sha256_hex,
    p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_session
  FROM public.supplier_verification_upload_sessions
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.payload_hash <> p_payload_hash THEN
    RAISE EXCEPTION 'Evidence upload idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT
    v_session.id, v_session.private_storage_bucket, v_session.private_storage_object_path,
    v_session.session_status, v_session.evidence_id, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_evidence_upload(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_upload_session_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(evidence_id UUID, evidence_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.supplier_verification_upload_sessions%ROWTYPE;
  v_case public.supplier_verification_cases%ROWTYPE;
  v_case_id UUID;
  v_evidence public.supplier_verification_evidence%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_upload_session_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid evidence upload completion request.' USING ERRCODE = '22023';
  END IF;

  -- Lock the case before the upload session. Session creation uses the same
  -- lock order, preventing a case/session deadlock during concurrent retries.
  SELECT verification_case_id INTO v_case_id
  FROM public.supplier_verification_upload_sessions
  WHERE id = p_upload_session_id
    AND uploaded_by_admin_user_id = p_admin_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Evidence upload session was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_case
  FROM public.supplier_verification_cases
  WHERE id = v_case_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification case was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_session
  FROM public.supplier_verification_upload_sessions
  WHERE id = p_upload_session_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.verification_case_id <> v_case.id THEN
    RAISE EXCEPTION 'Evidence upload session was not found.' USING ERRCODE = '22023';
  END IF;

  IF v_session.session_status = 'completed' AND v_session.evidence_id IS NOT NULL THEN
    SELECT * INTO v_evidence
    FROM public.supplier_verification_evidence
    WHERE id = v_session.evidence_id;
    RETURN QUERY SELECT v_session.evidence_id, v_evidence.evidence_status, FALSE;
    RETURN;
  END IF;

  IF v_session.session_status <> 'pending' OR v_session.expires_at <= now() THEN
    RAISE EXCEPTION 'Evidence upload session has expired or is no longer active.' USING ERRCODE = '22023';
  END IF;

  IF v_case.case_status NOT IN ('opened','opened','under_review') THEN
    RAISE EXCEPTION 'Verification case is not accepting evidence.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.supplier_verification_evidence(
    verification_case_id, evidence_type, evidence_status, private_storage_bucket,
    private_storage_object_path, original_file_name, mime_type, file_size_bytes,
    sha256_hex, uploaded_by_admin_user_id
  ) VALUES (
    v_session.verification_case_id, v_session.evidence_type, 'submitted',
    v_session.private_storage_bucket, v_session.private_storage_object_path,
    v_session.original_file_name, v_session.mime_type, v_session.file_size_bytes,
    v_session.sha256_hex, p_admin_user_id
  ) RETURNING * INTO v_evidence;

  UPDATE public.supplier_verification_upload_sessions
  SET session_status = 'completed', evidence_id = v_evidence.id, completed_at = now()
  WHERE id = v_session.id;

  UPDATE public.supplier_verification_cases
  SET case_status = 'under_review',
      submitted_at = COALESCE(submitted_at, now()),
      updated_at = now()
  WHERE id = v_case.id;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create', 'supplier_governance', 'supplier_verification_evidence',
    v_evidence.id::text, FALSE, NULL,
    'Uploaded supplier verification evidence to private storage.',
    NULL,
    jsonb_build_object(
      'verification_case_id', v_case.id,
      'evidence_type', v_evidence.evidence_type,
      'mime_type', v_evidence.mime_type,
      'file_size_bytes', v_evidence.file_size_bytes
    ),
    p_request_id, NULL,
    jsonb_build_object('upload_session_id', v_session.id)
  );

  RETURN QUERY SELECT v_evidence.id, v_evidence.evidence_status, TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_verification_evidence(
  p_reviewer_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_evidence_id UUID,
  p_decision TEXT,
  p_review_note TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(evidence_id UUID, evidence_status TEXT, verification_case_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_evidence public.supplier_verification_evidence%ROWTYPE;
  v_case public.supplier_verification_cases%ROWTYPE;
BEGIN
  IF p_reviewer_admin_user_id IS NULL OR p_evidence_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_decision NOT IN ('accepted','rejected')
     OR (p_review_note IS NOT NULL AND length(p_review_note) > 1000) THEN
    RAISE EXCEPTION 'Invalid evidence review request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_evidence
  FROM public.supplier_verification_evidence
  WHERE id = p_evidence_id
  FOR UPDATE;

  IF NOT FOUND OR v_evidence.evidence_status <> 'submitted' THEN
    RAISE EXCEPTION 'Evidence is not available for review.' USING ERRCODE = '22023';
  END IF;

  IF v_evidence.uploaded_by_admin_user_id = p_reviewer_admin_user_id THEN
    RAISE EXCEPTION 'The evidence uploader cannot review the same evidence.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_case
  FROM public.supplier_verification_cases
  WHERE id = v_evidence.verification_case_id
  FOR UPDATE;

  IF NOT FOUND OR v_case.case_status IN ('approved','rejected','closed') THEN
    RAISE EXCEPTION 'Verification case is closed to evidence review.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.supplier_verification_evidence
  SET evidence_status = p_decision,
      reviewed_by_admin_user_id = p_reviewer_admin_user_id,
      review_note = NULLIF(trim(p_review_note), ''),
      reviewed_at = now()
  WHERE id = p_evidence_id
  RETURNING * INTO v_evidence;

  UPDATE public.supplier_verification_cases
  SET case_status = CASE WHEN p_decision = 'rejected' THEN 'opened' ELSE 'under_review' END,
      updated_at = now()
  WHERE id = v_case.id;

  PERFORM public.record_admin_activity(
    p_reviewer_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'supplier_governance', 'supplier_verification_evidence',
    v_evidence.id::text, FALSE, NULL,
    'Reviewed supplier verification evidence.',
    NULL,
    jsonb_build_object(
      'verification_case_id', v_case.id,
      'decision', p_decision,
      'review_note_present', (NULLIF(trim(p_review_note), '') IS NOT NULL)
    ),
    p_request_id, NULL,
    jsonb_build_object('uploader_id', v_evidence.uploaded_by_admin_user_id)
  );

  RETURN QUERY SELECT v_evidence.id, v_evidence.evidence_status, v_evidence.verification_case_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_evidence_upload_session(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_supplier_evidence_upload_session(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_verification_upload_sessions IS
'Short-lived, idempotent server-managed sessions for private supplier evidence uploads. No signed URLs or storage paths are exposed to customer clients.';
COMMENT ON FUNCTION public.complete_supplier_evidence_upload(UUID, TEXT, UUID, TEXT) IS
'Atomically finalizes verified evidence metadata, moves the case into review, and records an append-only admin audit event.';
COMMENT ON FUNCTION public.review_supplier_verification_evidence(UUID, TEXT, UUID, TEXT, TEXT, TEXT) IS
'Records an audited evidence decision. The uploader cannot review their own evidence; this does not approve or activate a supplier.';

COMMIT;
