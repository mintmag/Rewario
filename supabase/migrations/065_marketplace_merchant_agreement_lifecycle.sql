-- Stage 9.5.127: private merchant agreement lifecycle and activation gates.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('manage_marketplace_agreements', 'Issue and manage merchant participation agreements and receive signed copies.'),
  ('verify_marketplace_agreements', 'Independently verify merchant-signed agreement documents.'),
  ('activate_marketplace_merchants', 'Activate merchants only after verification and agreement gates are satisfied.'),
  ('terminate_marketplace_agreements', 'Terminate merchant participation agreements and disable the related merchant account.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('marketplace_manager', 'manage_marketplace_agreements'),
  ('super_admin', 'manage_marketplace_agreements'),
  ('super_admin', 'verify_marketplace_agreements'),
  ('super_admin', 'activate_marketplace_merchants'),
  ('super_admin', 'terminate_marketplace_agreements')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_agreements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  agreement_reference TEXT NOT NULL UNIQUE,
  agreement_version TEXT NOT NULL CHECK (length(trim(agreement_version)) BETWEEN 1 AND 40),
  template_reference TEXT NOT NULL CHECK (length(trim(template_reference)) BETWEEN 1 AND 120),
  agreement_status TEXT NOT NULL CHECK (agreement_status IN ('issued','signed_copy_received','signed','expired','terminated')),
  issued_document_bucket TEXT NOT NULL DEFAULT 'rewario-merchant-agreements-private',
  issued_document_path TEXT NOT NULL UNIQUE,
  issued_document_original_file_name TEXT NOT NULL CHECK (length(trim(issued_document_original_file_name)) BETWEEN 1 AND 180),
  issued_document_sha256 TEXT NOT NULL CHECK (issued_document_sha256 ~ '^[a-f0-9]{64}$'),
  issued_document_size_bytes BIGINT NOT NULL CHECK (issued_document_size_bytes BETWEEN 1 AND 15728640),
  issued_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ CHECK (expires_at IS NULL OR expires_at > issued_at),
  signed_document_bucket TEXT,
  signed_document_path TEXT UNIQUE,
  signed_document_original_file_name TEXT,
  signed_document_sha256 TEXT,
  signed_document_size_bytes BIGINT,
  signer_full_name TEXT,
  signer_title TEXT,
  signer_email TEXT,
  signer_authority_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  signed_on DATE,
  signed_copy_uploaded_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  signed_copy_received_at TIMESTAMPTZ,
  verified_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ,
  verification_note TEXT,
  expired_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  expired_at TIMESTAMPTZ,
  terminated_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  terminated_at TIMESTAMPTZ,
  termination_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT merchant_agreement_signed_copy_fields_check CHECK (
    (signed_document_path IS NULL
      AND signed_document_bucket IS NULL
      AND signed_document_original_file_name IS NULL
      AND signed_document_sha256 IS NULL
      AND signed_document_size_bytes IS NULL
      AND signer_full_name IS NULL
      AND signer_title IS NULL
      AND signer_email IS NULL
      AND signer_authority_confirmed = FALSE
      AND signed_on IS NULL
      AND signed_copy_uploaded_by_admin_user_id IS NULL
      AND signed_copy_received_at IS NULL)
    OR
    (signed_document_bucket = 'rewario-merchant-agreements-private'
      AND signed_document_path IS NOT NULL
      AND signed_document_original_file_name IS NOT NULL
      AND signed_document_sha256 ~ '^[a-f0-9]{64}$'
      AND signed_document_size_bytes BETWEEN 1 AND 15728640
      AND signer_full_name IS NOT NULL
      AND signer_title IS NOT NULL
      AND signer_email IS NOT NULL
      AND signer_authority_confirmed = TRUE
      AND signed_on IS NOT NULL
      AND signed_copy_uploaded_by_admin_user_id IS NOT NULL
      AND signed_copy_received_at IS NOT NULL)
  ),
  CONSTRAINT merchant_agreement_signed_state_check CHECK (
    (agreement_status = 'issued' AND signed_document_path IS NULL)
    OR (agreement_status IN ('signed_copy_received','signed') AND signed_document_path IS NOT NULL)
    OR agreement_status IN ('expired','terminated')
  ),
  CONSTRAINT merchant_agreement_verification_pair_check CHECK (
    (agreement_status = 'signed' AND verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    OR
    (agreement_status IN ('issued','signed_copy_received') AND verified_by_admin_user_id IS NULL AND verified_at IS NULL)
    OR
    (agreement_status IN ('expired','terminated') AND (
      (verified_by_admin_user_id IS NULL AND verified_at IS NULL)
      OR (verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    ))
  ),
  CONSTRAINT merchant_agreement_expiry_pair_check CHECK (
    (agreement_status = 'expired' AND expires_at IS NOT NULL AND expired_by_admin_user_id IS NOT NULL AND expired_at IS NOT NULL)
    OR
    (agreement_status <> 'expired' AND expired_by_admin_user_id IS NULL AND expired_at IS NULL)
  ),
  CONSTRAINT merchant_agreement_termination_pair_check CHECK (
    (agreement_status = 'terminated' AND terminated_by_admin_user_id IS NOT NULL AND terminated_at IS NOT NULL
      AND length(trim(COALESCE(termination_note,''))) BETWEEN 10 AND 1000)
    OR
    (agreement_status <> 'terminated' AND terminated_by_admin_user_id IS NULL AND terminated_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_one_current_agreement_idx
  ON public.marketplace_merchant_agreements(merchant_id)
  WHERE agreement_status IN ('issued','signed_copy_received','signed');
CREATE INDEX IF NOT EXISTS marketplace_merchant_agreements_merchant_status_idx
  ON public.marketplace_merchant_agreements(merchant_id, agreement_status, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_agreement_upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  agreement_id UUID REFERENCES public.marketplace_merchant_agreements(id) ON DELETE RESTRICT,
  upload_kind TEXT NOT NULL CHECK (upload_kind IN ('issued_document','signed_copy')),
  agreement_version TEXT,
  template_reference TEXT,
  agreement_expires_at TIMESTAMPTZ,
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL DEFAULT 'application/pdf' CHECK (mime_type = 'application/pdf'),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 15728640),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  private_storage_object_path TEXT NOT NULL UNIQUE,
  signer_full_name TEXT,
  signer_title TEXT,
  signer_email TEXT,
  signer_authority_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  signed_on DATE,
  session_status TEXT NOT NULL DEFAULT 'pending' CHECK (session_status IN ('pending','completed')),
  result_agreement_id UUID REFERENCES public.marketplace_merchant_agreements(id) ON DELETE RESTRICT,
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '20 minutes'),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT merchant_agreement_upload_kind_fields_check CHECK (
    (upload_kind = 'issued_document'
      AND agreement_id IS NULL
      AND agreement_version IS NOT NULL
      AND length(trim(agreement_version)) BETWEEN 1 AND 40
      AND template_reference IS NOT NULL
      AND length(trim(template_reference)) BETWEEN 1 AND 120
      AND signer_full_name IS NULL AND signer_title IS NULL AND signer_email IS NULL
      AND signer_authority_confirmed = FALSE AND signed_on IS NULL)
    OR
    (upload_kind = 'signed_copy'
      AND agreement_id IS NOT NULL
      AND agreement_version IS NULL AND template_reference IS NULL AND agreement_expires_at IS NULL
      AND length(trim(COALESCE(signer_full_name,''))) BETWEEN 2 AND 150
      AND length(trim(COALESCE(signer_title,''))) BETWEEN 2 AND 100
      AND signer_email IS NOT NULL
      AND signer_authority_confirmed = TRUE
      AND signed_on IS NOT NULL)
  ),
  CONSTRAINT merchant_agreement_upload_completion_pair_check CHECK (
    (session_status = 'pending' AND result_agreement_id IS NULL AND completed_at IS NULL)
    OR
    (session_status = 'completed' AND result_agreement_id IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS marketplace_merchant_agreement_upload_expiry_idx
  ON public.marketplace_merchant_agreement_upload_sessions(expires_at)
  WHERE session_status = 'pending';

ALTER TABLE public.marketplace_merchant_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_agreement_upload_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchant_agreements,
  public.marketplace_merchant_agreement_upload_sessions
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_agreements,
  public.marketplace_merchant_agreement_upload_sessions TO service_role;

-- All merchant identity/status changes now go through audited atomic RPCs.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.marketplace_merchants FROM service_role;
GRANT SELECT ON TABLE public.marketplace_merchants TO service_role;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rewario-merchant-agreements-private', 'rewario-merchant-agreements-private', FALSE, 15728640, ARRAY['application/pdf']::TEXT[])
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  p_admin_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_merchant_id UUID,
  p_upload_kind TEXT,
  p_agreement_id UUID,
  p_agreement_version TEXT,
  p_template_reference TEXT,
  p_original_file_name TEXT,
  p_file_size_bytes BIGINT,
  p_sha256_hex TEXT,
  p_storage_object_path TEXT,
  p_signer_full_name TEXT DEFAULT NULL,
  p_signer_title TEXT DEFAULT NULL,
  p_signer_email TEXT DEFAULT NULL,
  p_signer_authority_confirmed BOOLEAN DEFAULT FALSE,
  p_signed_on DATE DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE(upload_session_id UUID, session_status TEXT, agreement_id UUID, storage_object_path TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_session public.marketplace_merchant_agreement_upload_sessions%ROWTYPE;
  v_merchant_id UUID;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_merchant_id IS NULL
     OR p_upload_kind IS NULL OR p_upload_kind NOT IN ('issued_document','signed_copy')
     OR p_original_file_name IS NULL OR length(trim(p_original_file_name)) NOT BETWEEN 1 AND 180
     OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 15728640
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_storage_object_path IS NULL
     OR p_storage_object_path !~ ('^merchant-agreements/' || p_merchant_id::text || '/(issued_document|signed_copy)/[0-9a-f-]{36}\.pdf$')
  THEN
    RAISE EXCEPTION 'Invalid merchant agreement upload request.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_merchant_id FOR UPDATE;
    SELECT * INTO v_session FROM public.marketplace_merchant_agreement_upload_sessions
      WHERE idempotency_key = p_idempotency_key FOR UPDATE;
    IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
       OR v_session.payload_hash <> p_payload_hash
       OR v_session.merchant_id <> p_merchant_id
       OR v_session.upload_kind <> p_upload_kind
       OR v_session.agreement_id IS DISTINCT FROM p_agreement_id THEN
      RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY SELECT v_session.id, v_session.session_status,
      v_session.result_agreement_id, v_session.private_storage_object_path, FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = p_merchant_id
  FOR UPDATE;

  IF NOT FOUND OR v_merchant.verification_status <> 'verified'
     OR v_merchant.merchant_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Merchant must be verified and not active before agreement processing.' USING ERRCODE = '22023';
  END IF;

  IF p_upload_kind = 'issued_document' THEN
    IF p_agreement_id IS NOT NULL
       OR p_agreement_version IS NULL OR length(trim(p_agreement_version)) NOT BETWEEN 1 AND 40
       OR p_template_reference IS NULL OR length(trim(p_template_reference)) NOT BETWEEN 1 AND 120
       OR p_signer_full_name IS NOT NULL OR p_signer_title IS NOT NULL OR p_signer_email IS NOT NULL
       OR p_signer_authority_confirmed IS DISTINCT FROM FALSE OR p_signed_on IS NOT NULL
       OR (p_expires_at IS NOT NULL AND (p_expires_at <= now() OR p_expires_at > now() + interval '5 years'))
       OR v_merchant.agreement_status NOT IN ('not_signed','expired') THEN
      RAISE EXCEPTION 'Issued agreement details or merchant agreement state are invalid.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.marketplace_merchant_agreements
      WHERE merchant_id = p_merchant_id
        AND agreement_status IN ('issued','signed_copy_received','signed')
    ) THEN
      RAISE EXCEPTION 'A current agreement already exists for this merchant.' USING ERRCODE = '23505';
    END IF;
  ELSE
    IF p_agreement_id IS NULL
       OR p_agreement_version IS NOT NULL OR p_template_reference IS NOT NULL
       OR length(trim(COALESCE(p_signer_full_name,''))) NOT BETWEEN 2 AND 150
       OR length(trim(COALESCE(p_signer_title,''))) NOT BETWEEN 2 AND 100
       OR p_signer_email IS NULL OR p_signer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
       OR p_signer_authority_confirmed IS DISTINCT FROM TRUE
       OR p_signed_on IS NULL OR p_signed_on > (now()::date + 1) THEN
      RAISE EXCEPTION 'Signed agreement signer details are invalid.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_agreement
    FROM public.marketplace_merchant_agreements
    WHERE id = p_agreement_id AND merchant_id = p_merchant_id
    FOR UPDATE;
    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR p_signed_on < v_agreement.issued_at::date THEN
      RAISE EXCEPTION 'The agreement is not awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.marketplace_merchant_agreement_upload_sessions(
    idempotency_key, payload_hash, merchant_id, agreement_id, upload_kind,
    agreement_version, template_reference, agreement_expires_at, original_file_name, file_size_bytes,
    sha256_hex, private_storage_object_path, signer_full_name, signer_title,
    signer_email, signer_authority_confirmed, signed_on, uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key, p_payload_hash, p_merchant_id, p_agreement_id, p_upload_kind,
    NULLIF(trim(p_agreement_version), ''), NULLIF(trim(p_template_reference), ''), p_expires_at,
    trim(p_original_file_name), p_file_size_bytes, p_sha256_hex, p_storage_object_path,
    NULLIF(trim(p_signer_full_name), ''), NULLIF(trim(p_signer_title), ''),
    NULLIF(lower(trim(p_signer_email)), ''), COALESCE(p_signer_authority_confirmed, FALSE),
    p_signed_on, p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_session
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.payload_hash <> p_payload_hash
     OR v_session.merchant_id <> p_merchant_id
     OR v_session.upload_kind <> p_upload_kind
     OR v_session.agreement_id IS DISTINCT FROM p_agreement_id THEN
    RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT v_session.id, v_session.session_status,
    v_session.result_agreement_id, v_session.private_storage_object_path, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_marketplace_merchant_agreement_upload(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_upload_session_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_reference TEXT, agreement_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_session public.marketplace_merchant_agreement_upload_sessions%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_upload_session_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid agreement upload completion request.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE id = p_upload_session_id AND uploaded_by_admin_user_id = p_admin_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = v_merchant_id
  FOR UPDATE;

  SELECT * INTO v_session
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE id = p_upload_session_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.merchant_id <> v_merchant.id THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  IF v_session.session_status = 'completed' AND v_session.result_agreement_id IS NOT NULL THEN
    SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id = v_session.result_agreement_id;
    RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference, v_agreement.agreement_status, FALSE;
    RETURN;
  END IF;

  IF v_session.session_status <> 'pending' OR v_session.expires_at <= now() THEN
    RAISE EXCEPTION 'Agreement upload session has expired or is no longer active.' USING ERRCODE = '22023';
  END IF;

  IF v_session.upload_kind = 'issued_document' THEN
    IF v_merchant.verification_status <> 'verified'
       OR v_merchant.merchant_status NOT IN ('pending','inactive')
       OR v_merchant.agreement_status NOT IN ('not_signed','expired')
       OR (v_session.agreement_expires_at IS NOT NULL AND v_session.agreement_expires_at <= now()) THEN
      RAISE EXCEPTION 'Merchant state changed before agreement issue.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.marketplace_merchant_agreements(
      merchant_id, agreement_reference, agreement_version, template_reference,
      agreement_status, issued_document_bucket, issued_document_path,
      issued_document_original_file_name, issued_document_sha256,
      issued_document_size_bytes, issued_by_admin_user_id, expires_at
    ) VALUES (
      v_merchant.id,
      'AGR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
      v_session.agreement_version, v_session.template_reference,
      'issued', 'rewario-merchant-agreements-private', v_session.private_storage_object_path,
      v_session.original_file_name, v_session.sha256_hex, v_session.file_size_bytes,
      p_admin_user_id, v_session.agreement_expires_at
    )
    RETURNING * INTO v_agreement;

    UPDATE public.marketplace_merchants
    SET agreement_status = 'pending'
    WHERE id = v_merchant.id
    RETURNING * INTO v_merchant;

    v_inserted := 1;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'create', 'merchant_governance', 'merchant_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Issued a private merchant participation agreement.',
      NULL,
      jsonb_build_object(
        'merchant_id', v_merchant.id,
        'agreement_reference', v_agreement.agreement_reference,
        'agreement_version', v_agreement.agreement_version,
        'agreement_status', v_agreement.agreement_status
      ),
      p_request_id, NULL,
      jsonb_build_object('template_reference', v_agreement.template_reference)
    );
  ELSE
    SELECT * INTO v_agreement
    FROM public.marketplace_merchant_agreements
    WHERE id = v_session.agreement_id AND merchant_id = v_merchant.id
    FOR UPDATE;

    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
       OR v_merchant.verification_status <> 'verified'
       OR v_merchant.merchant_status NOT IN ('pending','inactive')
       OR v_merchant.agreement_status <> 'pending' THEN
      RAISE EXCEPTION 'Agreement is no longer awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.marketplace_merchant_agreements
    SET agreement_status = 'signed_copy_received',
        signed_document_bucket = 'rewario-merchant-agreements-private',
        signed_document_path = v_session.private_storage_object_path,
        signed_document_original_file_name = v_session.original_file_name,
        signed_document_sha256 = v_session.sha256_hex,
        signed_document_size_bytes = v_session.file_size_bytes,
        signer_full_name = v_session.signer_full_name,
        signer_title = v_session.signer_title,
        signer_email = v_session.signer_email,
        signer_authority_confirmed = v_session.signer_authority_confirmed,
        signed_on = v_session.signed_on,
        signed_copy_uploaded_by_admin_user_id = p_admin_user_id,
        signed_copy_received_at = now()
    WHERE id = v_agreement.id
    RETURNING * INTO v_agreement;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'update', 'merchant_governance', 'merchant_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Received a merchant-signed agreement copy for independent verification.',
      jsonb_build_object('agreement_status','issued'),
      jsonb_build_object('agreement_status',v_agreement.agreement_status),
      p_request_id, NULL,
      jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
    );
  END IF;

  UPDATE public.marketplace_merchant_agreement_upload_sessions
  SET session_status = 'completed',
      result_agreement_id = v_agreement.id,
      completed_at = now()
  WHERE id = v_session.id;

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference,
    v_agreement.agreement_status, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_marketplace_merchant_signed_agreement(
  p_checker_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_verification_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_agreement_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
BEGIN
  IF p_checker_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_verification_note IS NULL OR length(trim(p_verification_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A verification note and valid agreement ID are required.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreements
  WHERE id = p_agreement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant agreement was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id = p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status <> 'signed_copy_received'
     OR v_agreement.issued_by_admin_user_id = p_checker_admin_user_id
     OR v_agreement.signed_copy_uploaded_by_admin_user_id = p_checker_admin_user_id
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'pending'
     OR v_merchant.merchant_status NOT IN ('pending','inactive')
     OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
     OR v_agreement.signed_on < v_agreement.issued_at::date THEN
    RAISE EXCEPTION 'Agreement is not eligible for independent signature verification.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status = 'signed',
      verified_by_admin_user_id = p_checker_admin_user_id,
      verified_at = now(),
      verification_note = trim(p_verification_note)
  WHERE id = v_agreement.id
  RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status = 'signed'
  WHERE id = v_merchant.id
  RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_checker_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Independently verified a merchant-signed agreement.',
    jsonb_build_object('agreement_status','signed_copy_received','merchant_agreement_status','pending'),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_agreement_status',v_merchant.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status,
    v_merchant.id, v_merchant.agreement_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_marketplace_merchant_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_merchant_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(merchant_id UUID, merchant_reference TEXT, merchant_status TEXT, agreement_reference TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_old_merchant_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_merchant_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid merchant activation request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants
  WHERE id = p_merchant_id FOR UPDATE;

  IF NOT FOUND OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
     OR v_merchant.merchant_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Merchant has not satisfied verification, agreement and account-state gates.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agreement
  FROM public.marketplace_merchant_agreements
  WHERE merchant_id = v_merchant.id
    AND agreement_status = 'signed'
  ORDER BY issued_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
     OR v_agreement.verified_by_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'A current independently verified agreement is required for merchant activation.' USING ERRCODE = '22023';
  END IF;

  v_old_merchant_status := v_merchant.merchant_status;

  IF p_admin_user_id IN (v_agreement.issued_by_admin_user_id, v_agreement.signed_copy_uploaded_by_admin_user_id) THEN
    RAISE EXCEPTION 'Agreement issuer or signed-copy uploader cannot activate the merchant.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.marketplace_merchants
  SET merchant_status = 'active'
  WHERE id = v_merchant.id
  RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant',
    v_merchant.id::text, TRUE, NULL,
    'Activated a verified merchant with a current independently verified agreement.',
    jsonb_build_object('merchant_status',v_old_merchant_status,'verification_status','verified','agreement_status','signed'),
    jsonb_build_object('merchant_status',v_merchant.merchant_status,'verification_status',v_merchant.verification_status,'agreement_status',v_merchant.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_merchant.id, v_merchant.merchant_reference,
    v_merchant.merchant_status, v_agreement.agreement_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_marketplace_merchant_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_old_agreement_status TEXT;
  v_old_merchant_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_agreement_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid agreement expiry request.' USING ERRCODE='22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed')
     OR v_agreement.expires_at IS NULL OR v_agreement.expires_at > now() THEN
    RAISE EXCEPTION 'Agreement is not eligible for expiry.' USING ERRCODE='22023';
  END IF;

  v_old_agreement_status := v_agreement.agreement_status;
  v_old_merchant_status := v_merchant.merchant_status;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status='expired', expired_by_admin_user_id=p_admin_user_id, expired_at=now()
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status='expired',
      merchant_status=CASE WHEN merchant_status='active' THEN 'inactive' ELSE merchant_status END
  WHERE id=v_merchant.id RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Expired a merchant participation agreement and blocked merchant activation.',
    jsonb_build_object('agreement_status',v_old_agreement_status,'merchant_status',v_old_merchant_status),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_status',v_merchant.merchant_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_merchant.id, v_merchant.merchant_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.terminate_marketplace_merchant_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_termination_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_old_agreement_status TEXT;
  v_old_merchant_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_termination_note IS NULL OR length(trim(p_termination_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A termination reason and valid agreement ID are required.' USING ERRCODE='22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed') THEN
    RAISE EXCEPTION 'Agreement is not eligible for termination.' USING ERRCODE='22023';
  END IF;

  v_old_agreement_status := v_agreement.agreement_status;
  v_old_merchant_status := v_merchant.merchant_status;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status='terminated',
      terminated_by_admin_user_id=p_admin_user_id,
      terminated_at=now(),
      termination_note=trim(p_termination_note)
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status='terminated',
      merchant_status=CASE WHEN merchant_status='active' THEN 'inactive' ELSE merchant_status END
  WHERE id=v_merchant.id RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Terminated a merchant participation agreement and disabled the merchant account.',
    jsonb_build_object('agreement_status',v_old_agreement_status,'merchant_status',v_old_merchant_status),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_status',v_merchant.merchant_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_merchant.id, v_merchant.merchant_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_marketplace_merchant_agreement_upload(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_marketplace_merchant_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.terminate_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_marketplace_merchant_agreement_upload(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_marketplace_merchant_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.terminate_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.marketplace_merchant_agreements IS
'Private versioned merchant participation agreements. A merchant is not active until a signed agreement has been independently verified and an explicit activation RPC succeeds.';
COMMENT ON TABLE public.marketplace_merchant_agreement_upload_sessions IS
'Private idempotent sessions for server-validated PDF uploads of issued and merchant-signed agreement documents.';

COMMIT;

      AND signed_document_size_bytes BETWEEN 1 AND 15728640
      AND signer_full_name IS NOT NULL
      AND signer_title IS NOT NULL
      AND signer_email IS NOT NULL
      AND signer_authority_confirmed = TRUE
      AND signed_on IS NOT NULL
      AND signed_copy_uploaded_by_admin_user_id IS NOT NULL
      AND signed_copy_received_at IS NOT NULL)
  ),
  CONSTRAINT merchant_agreement_signed_state_check CHECK (
    (agreement_status = 'issued' AND signed_document_path IS NULL)
    OR (agreement_status IN ('signed_copy_received','signed') AND signed_document_path IS NOT NULL)
    OR agreement_status IN ('expired','terminated')
  ),
  CONSTRAINT merchant_agreement_verification_pair_check CHECK (
    (agreement_status = 'signed' AND verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    OR
    (agreement_status IN ('issued','signed_copy_received') AND verified_by_admin_user_id IS NULL AND verified_at IS NULL)
    OR
    (agreement_status IN ('expired','terminated') AND (
      (verified_by_admin_user_id IS NULL AND verified_at IS NULL)
      OR (verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    ))
  ),
  CONSTRAINT merchant_agreement_expiry_pair_check CHECK (
    (agreement_status = 'expired' AND expired_by_admin_user_id IS NOT NULL AND expired_at IS NOT NULL)
    OR
    (agreement_status <> 'expired' AND expired_by_admin_user_id IS NULL AND expired_at IS NULL)
  ),
  CONSTRAINT merchant_agreement_termination_pair_check CHECK (
    (agreement_status = 'terminated' AND terminated_by_admin_user_id IS NOT NULL AND terminated_at IS NOT NULL
      AND length(trim(COALESCE(termination_note,''))) BETWEEN 10 AND 1000)
    OR
    (agreement_status <> 'terminated' AND terminated_by_admin_user_id IS NULL AND terminated_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_merchant_one_current_agreement_idx
  ON public.marketplace_merchant_agreements(merchant_id)
  WHERE agreement_status IN ('issued','signed_copy_received','signed');
CREATE INDEX IF NOT EXISTS marketplace_merchant_agreements_merchant_status_idx
  ON public.marketplace_merchant_agreements(merchant_id, agreement_status, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_agreement_upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  agreement_id UUID REFERENCES public.marketplace_merchant_agreements(id) ON DELETE RESTRICT,
  upload_kind TEXT NOT NULL CHECK (upload_kind IN ('issued_document','signed_copy')),
  agreement_version TEXT,
  template_reference TEXT,
  original_file_name TEXT NOT NULL CHECK (length(trim(original_file_name)) BETWEEN 1 AND 180),
  mime_type TEXT NOT NULL DEFAULT 'application/pdf' CHECK (mime_type = 'application/pdf'),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 15728640),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  private_storage_object_path TEXT NOT NULL UNIQUE,
  signer_full_name TEXT,
  signer_title TEXT,
  signer_email TEXT,
  signer_authority_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  signed_on DATE,
  session_status TEXT NOT NULL DEFAULT 'pending' CHECK (session_status IN ('pending','completed')),
  result_agreement_id UUID REFERENCES public.marketplace_merchant_agreements(id) ON DELETE RESTRICT,
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '20 minutes'),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT merchant_agreement_upload_kind_fields_check CHECK (
    (upload_kind = 'issued_document'
      AND agreement_id IS NULL
      AND agreement_version IS NOT NULL
      AND length(trim(agreement_version)) BETWEEN 1 AND 40
      AND template_reference IS NOT NULL
      AND length(trim(template_reference)) BETWEEN 1 AND 120
      AND signer_full_name IS NULL AND signer_title IS NULL AND signer_email IS NULL
      AND signer_authority_confirmed = FALSE AND signed_on IS NULL)
    OR
    (upload_kind = 'signed_copy'
      AND agreement_id IS NOT NULL
      AND agreement_version IS NULL AND template_reference IS NULL
      AND length(trim(COALESCE(signer_full_name,''))) BETWEEN 2 AND 150
      AND length(trim(COALESCE(signer_title,''))) BETWEEN 2 AND 100
      AND signer_email IS NOT NULL
      AND signer_authority_confirmed = TRUE
      AND signed_on IS NOT NULL)
  ),
  CONSTRAINT merchant_agreement_upload_completion_pair_check CHECK (
    (session_status = 'pending' AND result_agreement_id IS NULL AND completed_at IS NULL)
    OR
    (session_status = 'completed' AND result_agreement_id IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS marketplace_merchant_agreement_upload_expiry_idx
  ON public.marketplace_merchant_agreement_upload_sessions(expires_at)
  WHERE session_status = 'pending';

ALTER TABLE public.marketplace_merchant_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_agreement_upload_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchant_agreements,
  public.marketplace_merchant_agreement_upload_sessions
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_agreements,
  public.marketplace_merchant_agreement_upload_sessions TO service_role;

-- All merchant identity/status changes now go through audited atomic RPCs.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.marketplace_merchants FROM service_role;
GRANT SELECT ON TABLE public.marketplace_merchants TO service_role;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rewario-merchant-agreements-private', 'rewario-merchant-agreements-private', FALSE, 15728640, ARRAY['application/pdf']::TEXT[])
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  p_admin_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_merchant_id UUID,
  p_upload_kind TEXT,
  p_agreement_id UUID,
  p_agreement_version TEXT,
  p_template_reference TEXT,
  p_original_file_name TEXT,
  p_file_size_bytes BIGINT,
  p_sha256_hex TEXT,
  p_storage_object_path TEXT,
  p_signer_full_name TEXT DEFAULT NULL,
  p_signer_title TEXT DEFAULT NULL,
  p_signer_email TEXT DEFAULT NULL,
  p_signer_authority_confirmed BOOLEAN DEFAULT FALSE,
  p_signed_on DATE DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE(upload_session_id UUID, session_status TEXT, agreement_id UUID, storage_object_path TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_session public.marketplace_merchant_agreement_upload_sessions%ROWTYPE;
  v_merchant_id UUID;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_merchant_id IS NULL
     OR p_upload_kind IS NULL OR p_upload_kind NOT IN ('issued_document','signed_copy')
     OR p_original_file_name IS NULL OR length(trim(p_original_file_name)) NOT BETWEEN 1 AND 180
     OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 15728640
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_storage_object_path IS NULL
     OR p_storage_object_path !~ ('^merchant-agreements/' || p_merchant_id::text || '/(issued_document|signed_copy)/[0-9a-f-]{36}\.pdf$')
  THEN
    RAISE EXCEPTION 'Invalid merchant agreement upload request.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_merchant_id FOR UPDATE;
    SELECT * INTO v_session FROM public.marketplace_merchant_agreement_upload_sessions
      WHERE idempotency_key = p_idempotency_key FOR UPDATE;
    IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
       OR v_session.payload_hash <> p_payload_hash
       OR v_session.merchant_id <> p_merchant_id THEN
      RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY SELECT v_session.id, v_session.session_status,
      v_session.result_agreement_id, v_session.private_storage_object_path, FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = p_merchant_id
  FOR UPDATE;

  IF NOT FOUND OR v_merchant.verification_status <> 'verified'
     OR v_merchant.merchant_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Merchant must be verified and not active before agreement processing.' USING ERRCODE = '22023';
  END IF;

  IF p_upload_kind = 'issued_document' THEN
    IF p_agreement_id IS NOT NULL
       OR p_agreement_version IS NULL OR length(trim(p_agreement_version)) NOT BETWEEN 1 AND 40
       OR p_template_reference IS NULL OR length(trim(p_template_reference)) NOT BETWEEN 1 AND 120
       OR p_signer_full_name IS NOT NULL OR p_signer_title IS NOT NULL OR p_signer_email IS NOT NULL
       OR p_signer_authority_confirmed IS DISTINCT FROM FALSE OR p_signed_on IS NOT NULL
       OR (p_expires_at IS NOT NULL AND (p_expires_at <= now() OR p_expires_at > now() + interval '5 years'))
       OR v_merchant.agreement_status NOT IN ('not_signed','expired') THEN
      RAISE EXCEPTION 'Issued agreement details or merchant agreement state are invalid.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.marketplace_merchant_agreements
      WHERE merchant_id = p_merchant_id
        AND agreement_status IN ('issued','signed_copy_received','signed')
    ) THEN
      RAISE EXCEPTION 'A current agreement already exists for this merchant.' USING ERRCODE = '23505';
    END IF;
  ELSE
    IF p_agreement_id IS NULL
       OR p_agreement_version IS NOT NULL OR p_template_reference IS NOT NULL
       OR length(trim(COALESCE(p_signer_full_name,''))) NOT BETWEEN 2 AND 150
       OR length(trim(COALESCE(p_signer_title,''))) NOT BETWEEN 2 AND 100
       OR p_signer_email IS NULL OR p_signer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
       OR p_signer_authority_confirmed IS DISTINCT FROM TRUE
       OR p_signed_on IS NULL OR p_signed_on > (now()::date + 1) THEN
      RAISE EXCEPTION 'Signed agreement signer details are invalid.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_agreement
    FROM public.marketplace_merchant_agreements
    WHERE id = p_agreement_id AND merchant_id = p_merchant_id
    FOR UPDATE;
    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR p_signed_on < v_agreement.issued_at::date THEN
      RAISE EXCEPTION 'The agreement is not awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.marketplace_merchant_agreement_upload_sessions(
    idempotency_key, payload_hash, merchant_id, agreement_id, upload_kind,
    agreement_version, template_reference, original_file_name, file_size_bytes,
    sha256_hex, private_storage_object_path, signer_full_name, signer_title,
    signer_email, signer_authority_confirmed, signed_on, uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key, p_payload_hash, p_merchant_id, p_agreement_id, p_upload_kind,
    NULLIF(trim(p_agreement_version), ''), NULLIF(trim(p_template_reference), ''),
    trim(p_original_file_name), p_file_size_bytes, p_sha256_hex, p_storage_object_path,
    NULLIF(trim(p_signer_full_name), ''), NULLIF(trim(p_signer_title), ''),
    NULLIF(lower(trim(p_signer_email)), ''), COALESCE(p_signer_authority_confirmed, FALSE),
    p_signed_on, p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_session
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.payload_hash <> p_payload_hash
     OR v_session.merchant_id <> p_merchant_id THEN
    RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT v_session.id, v_session.session_status,
    v_session.result_agreement_id, v_session.private_storage_object_path, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_marketplace_merchant_agreement_upload(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_upload_session_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_reference TEXT, agreement_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_session public.marketplace_merchant_agreement_upload_sessions%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_upload_session_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid agreement upload completion request.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE id = p_upload_session_id AND uploaded_by_admin_user_id = p_admin_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = v_merchant_id
  FOR UPDATE;

  SELECT * INTO v_session
  FROM public.marketplace_merchant_agreement_upload_sessions
  WHERE id = p_upload_session_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.merchant_id <> v_merchant.id THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  IF v_session.session_status = 'completed' AND v_session.result_agreement_id IS NOT NULL THEN
    SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id = v_session.result_agreement_id;
    RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference, v_agreement.agreement_status, FALSE;
    RETURN;
  END IF;

  IF v_session.session_status <> 'pending' OR v_session.expires_at <= now() THEN
    RAISE EXCEPTION 'Agreement upload session has expired or is no longer active.' USING ERRCODE = '22023';
  END IF;

  IF v_session.upload_kind = 'issued_document' THEN
    IF v_merchant.verification_status <> 'verified'
       OR v_merchant.merchant_status NOT IN ('pending','inactive')
       OR v_merchant.agreement_status NOT IN ('not_signed','expired') THEN
      RAISE EXCEPTION 'Merchant state changed before agreement issue.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.marketplace_merchant_agreements(
      merchant_id, agreement_reference, agreement_version, template_reference,
      agreement_status, issued_document_bucket, issued_document_path,
      issued_document_original_file_name, issued_document_sha256,
      issued_document_size_bytes, issued_by_admin_user_id, expires_at
    ) VALUES (
      v_merchant.id,
      'AGR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
      v_session.agreement_version, v_session.template_reference,
      'issued', 'rewario-merchant-agreements-private', v_session.private_storage_object_path,
      v_session.original_file_name, v_session.sha256_hex, v_session.file_size_bytes,
      p_admin_user_id, v_session.expires_at
    )
    RETURNING * INTO v_agreement;

    UPDATE public.marketplace_merchants
    SET agreement_status = 'pending'
    WHERE id = v_merchant.id
    RETURNING * INTO v_merchant;

    v_inserted := 1;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'create', 'merchant_governance', 'merchant_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Issued a private merchant participation agreement.',
      NULL,
      jsonb_build_object(
        'merchant_id', v_merchant.id,
        'agreement_reference', v_agreement.agreement_reference,
        'agreement_version', v_agreement.agreement_version,
        'agreement_status', v_agreement.agreement_status
      ),
      p_request_id, NULL,
      jsonb_build_object('template_reference', v_agreement.template_reference)
    );
  ELSE
    SELECT * INTO v_agreement
    FROM public.marketplace_merchant_agreements
    WHERE id = v_session.agreement_id AND merchant_id = v_merchant.id
    FOR UPDATE;

    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR v_merchant.agreement_status <> 'pending' THEN
      RAISE EXCEPTION 'Agreement is no longer awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.marketplace_merchant_agreements
    SET agreement_status = 'signed_copy_received',
        signed_document_bucket = 'rewario-merchant-agreements-private',
        signed_document_path = v_session.private_storage_object_path,
        signed_document_original_file_name = v_session.original_file_name,
        signed_document_sha256 = v_session.sha256_hex,
        signed_document_size_bytes = v_session.file_size_bytes,
        signer_full_name = v_session.signer_full_name,
        signer_title = v_session.signer_title,
        signer_email = v_session.signer_email,
        signer_authority_confirmed = v_session.signer_authority_confirmed,
        signed_on = v_session.signed_on,
        signed_copy_uploaded_by_admin_user_id = p_admin_user_id,
        signed_copy_received_at = now()
    WHERE id = v_agreement.id
    RETURNING * INTO v_agreement;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'update', 'merchant_governance', 'merchant_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Received a merchant-signed agreement copy for independent verification.',
      jsonb_build_object('agreement_status','issued'),
      jsonb_build_object('agreement_status',v_agreement.agreement_status),
      p_request_id, NULL,
      jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
    );
  END IF;

  UPDATE public.marketplace_merchant_agreement_upload_sessions
  SET session_status = 'completed',
      result_agreement_id = v_agreement.id,
      completed_at = now()
  WHERE id = v_session.id;

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference,
    v_agreement.agreement_status, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_marketplace_merchant_signed_agreement(
  p_checker_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_verification_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_agreement_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
BEGIN
  IF p_checker_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_verification_note IS NULL OR length(trim(p_verification_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A verification note and valid agreement ID are required.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_agreements
  WHERE id = p_agreement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant agreement was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id = p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status <> 'signed_copy_received'
     OR v_agreement.issued_by_admin_user_id = p_checker_admin_user_id
     OR v_agreement.signed_copy_uploaded_by_admin_user_id = p_checker_admin_user_id
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'pending'
     OR v_merchant.merchant_status NOT IN ('pending','inactive')
     OR v_agreement.signed_on < v_agreement.issued_at::date THEN
    RAISE EXCEPTION 'Agreement is not eligible for independent signature verification.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status = 'signed',
      verified_by_admin_user_id = p_checker_admin_user_id,
      verified_at = now(),
      verification_note = trim(p_verification_note)
  WHERE id = v_agreement.id
  RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status = 'signed'
  WHERE id = v_merchant.id
  RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_checker_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Independently verified a merchant-signed agreement.',
    jsonb_build_object('agreement_status','signed_copy_received','merchant_agreement_status','pending'),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_agreement_status',v_merchant.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status,
    v_merchant.id, v_merchant.agreement_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_marketplace_merchant_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_merchant_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(merchant_id UUID, merchant_reference TEXT, merchant_status TEXT, agreement_reference TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $
DECLARE
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
  v_old_merchant_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_merchant_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid merchant activation request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants
  WHERE id = p_merchant_id FOR UPDATE;

  IF NOT FOUND OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
     OR v_merchant.merchant_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Merchant has not satisfied verification, agreement and account-state gates.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agreement
  FROM public.marketplace_merchant_agreements
  WHERE merchant_id = v_merchant.id
    AND agreement_status = 'signed'
  ORDER BY issued_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
     OR v_agreement.verified_by_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'A current independently verified agreement is required for merchant activation.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.marketplace_merchants
  SET merchant_status = 'active'
  WHERE id = v_merchant.id
  RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant',
    v_merchant.id::text, TRUE, NULL,
    'Activated a verified merchant with a current independently verified agreement.',
    jsonb_build_object('merchant_status','pending','verification_status','verified','agreement_status','signed'),
    jsonb_build_object('merchant_status',v_merchant.merchant_status,'verification_status',v_merchant.verification_status,'agreement_status',v_merchant.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_merchant.id, v_merchant.merchant_reference,
    v_merchant.merchant_status, v_agreement.agreement_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_marketplace_merchant_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
BEGIN
  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed')
     OR v_agreement.expires_at IS NULL OR v_agreement.expires_at > now() THEN
    RAISE EXCEPTION 'Agreement is not eligible for expiry.' USING ERRCODE='22023';
  END IF;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status='expired', expired_by_admin_user_id=p_admin_user_id, expired_at=now()
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status='expired',
      merchant_status=CASE WHEN merchant_status='active' THEN 'inactive' ELSE merchant_status END
  WHERE id=v_merchant.id RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Expired a merchant participation agreement and blocked merchant activation.',
    jsonb_build_object('agreement_status','signed'),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_status',v_merchant.merchant_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_merchant.id, v_merchant.merchant_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.terminate_marketplace_merchant_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_termination_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, merchant_id UUID, merchant_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_agreement public.marketplace_merchant_agreements%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_termination_note IS NULL OR length(trim(p_termination_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A termination reason and valid agreement ID are required.' USING ERRCODE='22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.marketplace_merchant_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed') THEN
    RAISE EXCEPTION 'Agreement is not eligible for termination.' USING ERRCODE='22023';
  END IF;

  UPDATE public.marketplace_merchant_agreements
  SET agreement_status='terminated',
      terminated_by_admin_user_id=p_admin_user_id,
      terminated_at=now(),
      termination_note=trim(p_termination_note)
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.marketplace_merchants
  SET agreement_status='terminated',
      merchant_status=CASE WHEN merchant_status='active' THEN 'inactive' ELSE merchant_status END
  WHERE id=v_merchant.id RETURNING * INTO v_merchant;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'merchant_governance', 'merchant_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Terminated a merchant participation agreement and disabled the merchant account.',
    jsonb_build_object('agreement_status','active'),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'merchant_status',v_merchant.merchant_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_merchant.id, v_merchant.merchant_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_marketplace_merchant_agreement_upload(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_marketplace_merchant_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.terminate_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_marketplace_merchant_agreement_upload(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_marketplace_merchant_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_marketplace_merchant_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.terminate_marketplace_merchant_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.marketplace_merchant_agreements IS
'Private versioned merchant participation agreements. A merchant is not active until a signed agreement has been independently verified and an explicit activation RPC succeeds.';
COMMENT ON TABLE public.marketplace_merchant_agreement_upload_sessions IS
'Private idempotent sessions for server-validated PDF uploads of issued and merchant-signed agreement documents.';

COMMIT;
