-- Stage 9.5.136: private supplier agreement lifecycle and activation gates.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('manage_supplier_agreements', 'Issue and manage supplier participation agreements and receive signed copies.'),
  ('verify_supplier_agreements', 'Independently verify supplier-signed agreement documents.'),
  ('activate_suppliers', 'Activate suppliers only after verification and agreement gates are satisfied.'),
  ('terminate_supplier_agreements', 'Terminate supplier participation agreements and disable the related supplier account.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('super_admin', 'manage_supplier_agreements'),
  ('super_admin', 'verify_supplier_agreements'),
  ('super_admin', 'activate_suppliers'),
  ('super_admin', 'terminate_supplier_agreements')
ON CONFLICT (role_key, permission_key) DO NOTHING;

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_event_type_check CHECK (event_type IN (
    'supplier_created','verification_case_opened','verification_submitted','verification_decided',
    'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
    'supplier_activated','supplier_suspended','supplier_terminated',
    'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
    'product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
    'verification_evidence_uploaded','verification_evidence_reviewed'
  ));

CREATE OR REPLACE FUNCTION private.record_supplier_agreement_activity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $
DECLARE
  v_actor UUID;
  v_event TEXT;
BEGIN
  IF TG_OP='INSERT' THEN
    v_actor:=NEW.issued_by_admin_user_id;
    v_event:='agreement_issued';
  ELSIF NEW.agreement_status IS DISTINCT FROM OLD.agreement_status THEN
    IF NEW.agreement_status='signed' THEN
      v_actor:=NEW.verified_by_admin_user_id; v_event:='agreement_signed';
    ELSIF NEW.agreement_status='expired' THEN
      v_actor:=NEW.expired_by_admin_user_id; v_event:='agreement_expired';
    ELSIF NEW.agreement_status='terminated' THEN
      v_actor:=NEW.terminated_by_admin_user_id; v_event:='agreement_terminated';
    END IF;
  END IF;
  IF v_event IS NOT NULL AND v_actor IS NOT NULL THEN
    INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
    VALUES(NEW.supplier_id,v_actor,v_event,'agreement',NEW.id,
      jsonb_build_object('agreement_reference',NEW.agreement_reference,'agreement_status',NEW.agreement_status));
  END IF;
  RETURN NEW;
END;
$;
REVOKE ALL ON FUNCTION private.record_supplier_agreement_activity() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS supplier_agreement_activity_audit ON public.supplier_agreements;
CREATE TRIGGER supplier_agreement_activity_audit
AFTER INSERT OR UPDATE OF agreement_status ON public.supplier_agreements
FOR EACH ROW EXECUTE FUNCTION private.record_supplier_agreement_activity();

CREATE OR REPLACE FUNCTION private.record_supplier_status_activity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $
DECLARE v_event TEXT;
BEGIN
  IF NEW.supplier_status IS DISTINCT FROM OLD.supplier_status THEN
    IF NEW.supplier_status='active' THEN v_event:='supplier_activated';
    ELSIF NEW.supplier_status='suspended' THEN v_event:='supplier_suspended';
    ELSIF NEW.supplier_status='terminated' THEN v_event:='supplier_terminated';
    END IF;
    IF v_event IS NOT NULL THEN
      INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
      VALUES(NEW.id,COALESCE(
        (SELECT verified_by_admin_user_id FROM public.supplier_agreements
         WHERE supplier_id=NEW.id AND agreement_status='signed'
         ORDER BY issued_at DESC LIMIT 1),
        (SELECT terminated_by_admin_user_id FROM public.supplier_agreements
         WHERE supplier_id=NEW.id AND agreement_status='terminated'
         ORDER BY issued_at DESC LIMIT 1),
        (SELECT auth.uid())
      ),v_event,'supplier',NEW.id,
        jsonb_build_object('supplier_status',NEW.supplier_status));
    END IF;
  END IF;
  RETURN NEW;
END;
$;
REVOKE ALL ON FUNCTION private.record_supplier_status_activity() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS supplier_status_activity_audit ON public.suppliers;
CREATE TRIGGER supplier_status_activity_audit
AFTER UPDATE OF supplier_status ON public.suppliers
FOR EACH ROW EXECUTE FUNCTION private.record_supplier_status_activity();

CREATE TABLE IF NOT EXISTS public.supplier_agreements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  agreement_reference TEXT NOT NULL UNIQUE,
  agreement_version TEXT NOT NULL CHECK (length(trim(agreement_version)) BETWEEN 1 AND 40),
  template_reference TEXT NOT NULL CHECK (length(trim(template_reference)) BETWEEN 1 AND 120),
  agreement_status TEXT NOT NULL CHECK (agreement_status IN ('issued','signed_copy_received','signed','expired','terminated')),
  issued_document_bucket TEXT NOT NULL DEFAULT 'rewario-supplier-agreements-private',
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
  CONSTRAINT supplier_agreement_signed_copy_fields_check CHECK (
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
    (signed_document_bucket = 'rewario-supplier-agreements-private'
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
  CONSTRAINT supplier_agreement_signed_state_check CHECK (
    (agreement_status = 'issued' AND signed_document_path IS NULL)
    OR (agreement_status IN ('signed_copy_received','signed') AND signed_document_path IS NOT NULL)
    OR agreement_status IN ('expired','terminated')
  ),
  CONSTRAINT supplier_agreement_verification_pair_check CHECK (
    (agreement_status = 'signed' AND verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    OR
    (agreement_status IN ('issued','signed_copy_received') AND verified_by_admin_user_id IS NULL AND verified_at IS NULL)
    OR
    (agreement_status IN ('expired','terminated') AND (
      (verified_by_admin_user_id IS NULL AND verified_at IS NULL)
      OR (verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
    ))
  ),
  CONSTRAINT supplier_agreement_expiry_pair_check CHECK (
    (agreement_status = 'expired' AND expires_at IS NOT NULL AND expired_by_admin_user_id IS NOT NULL AND expired_at IS NOT NULL)
    OR
    (agreement_status <> 'expired' AND expired_by_admin_user_id IS NULL AND expired_at IS NULL)
  ),
  CONSTRAINT supplier_agreement_termination_pair_check CHECK (
    (agreement_status = 'terminated' AND terminated_by_admin_user_id IS NOT NULL AND terminated_at IS NOT NULL
      AND length(trim(COALESCE(termination_note,''))) BETWEEN 10 AND 1000)
    OR
    (agreement_status <> 'terminated' AND terminated_by_admin_user_id IS NULL AND terminated_at IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_one_current_agreement_idx
  ON public.supplier_agreements(supplier_id)
  WHERE agreement_status IN ('issued','signed_copy_received','signed');
CREATE INDEX IF NOT EXISTS supplier_agreements_supplier_status_idx
  ON public.supplier_agreements(supplier_id, agreement_status, issued_at DESC);

CREATE TABLE IF NOT EXISTS public.supplier_agreement_upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  agreement_id UUID REFERENCES public.supplier_agreements(id) ON DELETE RESTRICT,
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
  result_agreement_id UUID REFERENCES public.supplier_agreements(id) ON DELETE RESTRICT,
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '20 minutes'),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_agreement_upload_kind_fields_check CHECK (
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
  CONSTRAINT supplier_agreement_upload_completion_pair_check CHECK (
    (session_status = 'pending' AND result_agreement_id IS NULL AND completed_at IS NULL)
    OR
    (session_status = 'completed' AND result_agreement_id IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS supplier_agreement_upload_expiry_idx
  ON public.supplier_agreement_upload_sessions(expires_at)
  WHERE session_status = 'pending';

ALTER TABLE public.supplier_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_agreement_upload_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.supplier_agreements,
  public.supplier_agreement_upload_sessions
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.supplier_agreements,
  public.supplier_agreement_upload_sessions TO service_role;

-- All supplier identity/status changes now go through audited atomic RPCs.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.suppliers FROM service_role;
GRANT SELECT ON TABLE public.suppliers TO service_role;

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('rewario-supplier-agreements-private', 'rewario-supplier-agreements-private', FALSE, 15728640, ARRAY['application/pdf']::TEXT[])
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.create_supplier_agreement_upload_session(
  p_admin_user_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_supplier_id UUID,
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
  v_supplier public.suppliers%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
  v_session public.supplier_agreement_upload_sessions%ROWTYPE;
  v_supplier_id UUID;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_supplier_id IS NULL
     OR p_upload_kind IS NULL OR p_upload_kind NOT IN ('issued_document','signed_copy')
     OR p_original_file_name IS NULL OR length(trim(p_original_file_name)) NOT BETWEEN 1 AND 180
     OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 15728640
     OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
     OR p_storage_object_path IS NULL
     OR p_storage_object_path !~ ('^supplier-agreements/' || p_supplier_id::text || '/' || p_upload_kind || '/[0-9a-f-]{36}\.pdf$')
  THEN
    RAISE EXCEPTION 'Invalid supplier agreement upload request.' USING ERRCODE = '22023';
  END IF;

  SELECT supplier_id INTO v_supplier_id
  FROM public.supplier_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    SELECT * INTO v_supplier FROM public.suppliers WHERE id = v_supplier_id FOR UPDATE;
    SELECT * INTO v_session FROM public.supplier_agreement_upload_sessions
      WHERE idempotency_key = p_idempotency_key FOR UPDATE;
    IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
       OR v_session.payload_hash <> p_payload_hash
       OR v_session.supplier_id <> p_supplier_id
       OR v_session.upload_kind <> p_upload_kind
       OR v_session.agreement_id IS DISTINCT FROM p_agreement_id THEN
      RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY SELECT v_session.id, v_session.session_status,
      v_session.result_agreement_id, v_session.private_storage_object_path, FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = p_supplier_id
  FOR UPDATE;

  IF NOT FOUND OR v_supplier.verification_status <> 'verified'
     OR v_supplier.supplier_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Supplier must be verified and not active before agreement processing.' USING ERRCODE = '22023';
  END IF;

  IF p_upload_kind = 'issued_document' THEN
    IF p_agreement_id IS NOT NULL
       OR p_agreement_version IS NULL OR length(trim(p_agreement_version)) NOT BETWEEN 1 AND 40
       OR p_template_reference IS NULL OR length(trim(p_template_reference)) NOT BETWEEN 1 AND 120
       OR p_signer_full_name IS NOT NULL OR p_signer_title IS NOT NULL OR p_signer_email IS NOT NULL
       OR p_signer_authority_confirmed IS DISTINCT FROM FALSE OR p_signed_on IS NOT NULL
       OR (p_expires_at IS NOT NULL AND (p_expires_at <= now() OR p_expires_at > now() + interval '5 years'))
       OR v_supplier.agreement_status NOT IN ('not_signed','expired') THEN
      RAISE EXCEPTION 'Issued agreement details or supplier agreement state are invalid.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.supplier_agreements
      WHERE supplier_id = p_supplier_id
        AND agreement_status IN ('issued','signed_copy_received','signed')
    ) THEN
      RAISE EXCEPTION 'A current agreement already exists for this supplier.' USING ERRCODE = '23505';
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
    FROM public.supplier_agreements
    WHERE id = p_agreement_id AND supplier_id = p_supplier_id
    FOR UPDATE;
    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR p_signed_on < v_agreement.issued_at::date THEN
      RAISE EXCEPTION 'The agreement is not awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.supplier_agreement_upload_sessions(
    idempotency_key, payload_hash, supplier_id, agreement_id, upload_kind,
    agreement_version, template_reference, agreement_expires_at, original_file_name, file_size_bytes,
    sha256_hex, private_storage_object_path, signer_full_name, signer_title,
    signer_email, signer_authority_confirmed, signed_on, uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key, p_payload_hash, p_supplier_id, p_agreement_id, p_upload_kind,
    NULLIF(trim(p_agreement_version), ''), NULLIF(trim(p_template_reference), ''), p_expires_at,
    trim(p_original_file_name), p_file_size_bytes, p_sha256_hex, p_storage_object_path,
    NULLIF(trim(p_signer_full_name), ''), NULLIF(trim(p_signer_title), ''),
    NULLIF(lower(trim(p_signer_email)), ''), COALESCE(p_signer_authority_confirmed, FALSE),
    p_signed_on, p_admin_user_id
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_session
  FROM public.supplier_agreement_upload_sessions
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.payload_hash <> p_payload_hash
     OR v_session.supplier_id <> p_supplier_id
     OR v_session.upload_kind <> p_upload_kind
     OR v_session.agreement_id IS DISTINCT FROM p_agreement_id THEN
    RAISE EXCEPTION 'Agreement upload idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY SELECT v_session.id, v_session.session_status,
    v_session.result_agreement_id, v_session.private_storage_object_path, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_agreement_upload(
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
  v_supplier_id UUID;
  v_supplier public.suppliers%ROWTYPE;
  v_session public.supplier_agreement_upload_sessions%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_upload_session_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid agreement upload completion request.' USING ERRCODE = '22023';
  END IF;

  SELECT supplier_id INTO v_supplier_id
  FROM public.supplier_agreement_upload_sessions
  WHERE id = p_upload_session_id AND uploaded_by_admin_user_id = p_admin_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_supplier
  FROM public.suppliers
  WHERE id = v_supplier_id
  FOR UPDATE;

  SELECT * INTO v_session
  FROM public.supplier_agreement_upload_sessions
  WHERE id = p_upload_session_id
  FOR UPDATE;

  IF NOT FOUND OR v_session.uploaded_by_admin_user_id <> p_admin_user_id
     OR v_session.supplier_id <> v_supplier.id THEN
    RAISE EXCEPTION 'Agreement upload session was not found.' USING ERRCODE = '22023';
  END IF;

  IF v_session.session_status = 'completed' AND v_session.result_agreement_id IS NOT NULL THEN
    SELECT * INTO v_agreement FROM public.supplier_agreements WHERE id = v_session.result_agreement_id;
    RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference, v_agreement.agreement_status, FALSE;
    RETURN;
  END IF;

  IF v_session.session_status <> 'pending' OR v_session.expires_at <= now() THEN
    RAISE EXCEPTION 'Agreement upload session has expired or is no longer active.' USING ERRCODE = '22023';
  END IF;

  IF v_session.upload_kind = 'issued_document' THEN
    IF v_supplier.verification_status <> 'verified'
       OR v_supplier.supplier_status NOT IN ('pending','inactive')
       OR v_supplier.agreement_status NOT IN ('not_signed','expired')
       OR (v_session.agreement_expires_at IS NOT NULL AND v_session.agreement_expires_at <= now()) THEN
      RAISE EXCEPTION 'Supplier state changed before agreement issue.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.supplier_agreements(
      supplier_id, agreement_reference, agreement_version, template_reference,
      agreement_status, issued_document_bucket, issued_document_path,
      issued_document_original_file_name, issued_document_sha256,
      issued_document_size_bytes, issued_by_admin_user_id, expires_at
    ) VALUES (
      v_supplier.id,
      'AGR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
      v_session.agreement_version, v_session.template_reference,
      'issued', 'rewario-supplier-agreements-private', v_session.private_storage_object_path,
      v_session.original_file_name, v_session.sha256_hex, v_session.file_size_bytes,
      p_admin_user_id, v_session.agreement_expires_at
    )
    RETURNING * INTO v_agreement;

    UPDATE public.suppliers
    SET agreement_status = 'pending'
    WHERE id = v_supplier.id
    RETURNING * INTO v_supplier;

    v_inserted := 1;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'create', 'supplier_governance', 'supplier_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Issued a private supplier participation agreement.',
      NULL,
      jsonb_build_object(
        'supplier_id', v_supplier.id,
        'agreement_reference', v_agreement.agreement_reference,
        'agreement_version', v_agreement.agreement_version,
        'agreement_status', v_agreement.agreement_status
      ),
      p_request_id, NULL,
      jsonb_build_object('template_reference', v_agreement.template_reference)
    );
  ELSE
    SELECT * INTO v_agreement
    FROM public.supplier_agreements
    WHERE id = v_session.agreement_id AND supplier_id = v_supplier.id
    FOR UPDATE;

    IF NOT FOUND OR v_agreement.agreement_status <> 'issued'
       OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
       OR v_supplier.verification_status <> 'verified'
       OR v_supplier.supplier_status NOT IN ('pending','inactive')
       OR v_supplier.agreement_status <> 'pending' THEN
      RAISE EXCEPTION 'Agreement is no longer awaiting a signed copy.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.supplier_agreements
    SET agreement_status = 'signed_copy_received',
        signed_document_bucket = 'rewario-supplier-agreements-private',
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

    v_inserted := 1;

    PERFORM public.record_admin_activity(
      p_admin_user_id, p_admin_role_snapshot,
      jsonb_build_object('scope_type','global','scope_id','*'),
      'update', 'supplier_governance', 'supplier_agreement',
      v_agreement.id::text, TRUE, NULL,
      'Received a supplier-signed agreement copy for independent verification.',
      jsonb_build_object('agreement_status','issued'),
      jsonb_build_object('agreement_status',v_agreement.agreement_status),
      p_request_id, NULL,
      jsonb_build_object('supplier_id',v_supplier.id,'agreement_reference',v_agreement.agreement_reference)
    );
  END IF;

  UPDATE public.supplier_agreement_upload_sessions
  SET session_status = 'completed',
      result_agreement_id = v_agreement.id,
      completed_at = now()
  WHERE id = v_session.id;

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_reference,
    v_agreement.agreement_status, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_supplier_signed_agreement(
  p_checker_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_verification_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, supplier_id UUID, supplier_agreement_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_supplier_id UUID;
  v_supplier public.suppliers%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
BEGIN
  IF p_checker_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_verification_note IS NULL OR length(trim(p_verification_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A verification note and valid agreement ID are required.' USING ERRCODE = '22023';
  END IF;

  SELECT agreement_lookup.supplier_id INTO v_supplier_id
  FROM public.supplier_agreements AS agreement_lookup
  WHERE agreement_lookup.id = p_agreement_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier agreement was not found.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id = v_supplier_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.supplier_agreements WHERE id = p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status <> 'signed_copy_received'
     OR v_supplier.verification_status <> 'verified'
     OR v_supplier.agreement_status <> 'pending'
     OR v_supplier.supplier_status NOT IN ('pending','inactive')
     OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
     OR v_agreement.signed_on < v_agreement.issued_at::date THEN
    RAISE EXCEPTION 'Agreement is not eligible for independent signature verification.' USING ERRCODE = '22023';
  END IF;

  IF v_agreement.issued_by_admin_user_id = p_checker_admin_user_id
     OR v_agreement.signed_copy_uploaded_by_admin_user_id = p_checker_admin_user_id THEN
    RAISE EXCEPTION 'The issuer or signed-copy uploader cannot verify their own agreement.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.supplier_agreements
  SET agreement_status = 'signed',
      verified_by_admin_user_id = p_checker_admin_user_id,
      verified_at = now(),
      verification_note = trim(p_verification_note)
  WHERE id = v_agreement.id
  RETURNING * INTO v_agreement;

  UPDATE public.suppliers
  SET agreement_status = 'signed'
  WHERE id = v_supplier.id
  RETURNING * INTO v_supplier;

  PERFORM public.record_admin_activity(
    p_checker_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'supplier_governance', 'supplier_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Independently verified a supplier-signed agreement.',
    jsonb_build_object('agreement_status','signed_copy_received','supplier_agreement_status','pending'),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'supplier_agreement_status',v_supplier.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('supplier_id',v_supplier.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status,
    v_supplier.id, v_supplier.agreement_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_supplier_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_supplier_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(supplier_id UUID, supplier_reference TEXT, supplier_status TEXT, agreement_reference TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_supplier public.suppliers%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
  v_old_supplier_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_supplier_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid supplier activation request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers
  WHERE id = p_supplier_id FOR UPDATE;

  IF NOT FOUND OR v_supplier.verification_status <> 'verified'
     OR v_supplier.agreement_status <> 'signed'
     OR v_supplier.supplier_status NOT IN ('pending','inactive') THEN
    RAISE EXCEPTION 'Supplier has not satisfied verification, agreement and account-state gates.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_agreement
  FROM public.supplier_agreements AS current_agreement
  WHERE current_agreement.supplier_id = v_supplier.id
    AND current_agreement.agreement_status = 'signed'
  ORDER BY current_agreement.issued_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR (v_agreement.expires_at IS NOT NULL AND v_agreement.expires_at <= now())
     OR v_agreement.verified_by_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'A current independently verified agreement is required for supplier activation.' USING ERRCODE = '22023';
  END IF;

  v_old_supplier_status := v_supplier.supplier_status;

  IF p_admin_user_id IN (v_agreement.issued_by_admin_user_id, v_agreement.signed_copy_uploaded_by_admin_user_id) THEN
    RAISE EXCEPTION 'Agreement issuer or signed-copy uploader cannot activate the supplier.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.suppliers
  SET supplier_status = 'active'
  WHERE id = v_supplier.id
  RETURNING * INTO v_supplier;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'supplier_governance', 'supplier',
    v_supplier.id::text, TRUE, NULL,
    'Activated a verified supplier with a current independently verified agreement.',
    jsonb_build_object('supplier_status',v_old_supplier_status,'verification_status','verified','agreement_status','signed'),
    jsonb_build_object('supplier_status',v_supplier.supplier_status,'verification_status',v_supplier.verification_status,'agreement_status',v_supplier.agreement_status),
    p_request_id, NULL,
    jsonb_build_object('agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_supplier.id, v_supplier.supplier_reference,
    v_supplier.supplier_status, v_agreement.agreement_reference;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_supplier_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, supplier_id UUID, supplier_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_supplier_id UUID;
  v_supplier public.suppliers%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
  v_old_agreement_status TEXT;
  v_old_supplier_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_agreement_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0 THEN
    RAISE EXCEPTION 'Invalid agreement expiry request.' USING ERRCODE='22023';
  END IF;

  SELECT agreement_lookup.supplier_id INTO v_supplier_id FROM public.supplier_agreements AS agreement_lookup WHERE agreement_lookup.id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_supplier_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.supplier_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed')
     OR v_agreement.expires_at IS NULL OR v_agreement.expires_at > now() THEN
    RAISE EXCEPTION 'Agreement is not eligible for expiry.' USING ERRCODE='22023';
  END IF;

  v_old_agreement_status := v_agreement.agreement_status;
  v_old_supplier_status := v_supplier.supplier_status;

  UPDATE public.supplier_agreements
  SET agreement_status='expired', expired_by_admin_user_id=p_admin_user_id, expired_at=now()
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.suppliers AS supplier
  SET agreement_status='expired',
      supplier_status=CASE WHEN supplier.supplier_status='active' THEN 'inactive' ELSE supplier.supplier_status END
  WHERE supplier.id=v_supplier.id RETURNING supplier.* INTO v_supplier;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'supplier_governance', 'supplier_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Expired a supplier participation agreement and blocked supplier activation.',
    jsonb_build_object('agreement_status',v_old_agreement_status,'supplier_status',v_old_supplier_status),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'supplier_status',v_supplier.supplier_status),
    p_request_id, NULL,
    jsonb_build_object('supplier_id',v_supplier.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_supplier.id, v_supplier.supplier_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.terminate_supplier_agreement_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_agreement_id UUID,
  p_termination_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(agreement_id UUID, agreement_status TEXT, supplier_id UUID, supplier_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_supplier_id UUID;
  v_supplier public.suppliers%ROWTYPE;
  v_agreement public.supplier_agreements%ROWTYPE;
  v_old_agreement_status TEXT;
  v_old_supplier_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_agreement_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_termination_note IS NULL OR length(trim(p_termination_note)) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'A termination reason and valid agreement ID are required.' USING ERRCODE='22023';
  END IF;

  SELECT agreement_lookup.supplier_id INTO v_supplier_id FROM public.supplier_agreements AS agreement_lookup WHERE agreement_lookup.id=p_agreement_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Agreement was not found.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_supplier_id FOR UPDATE;
  SELECT * INTO v_agreement FROM public.supplier_agreements WHERE id=p_agreement_id FOR UPDATE;

  IF NOT FOUND OR v_agreement.agreement_status NOT IN ('issued','signed_copy_received','signed') THEN
    RAISE EXCEPTION 'Agreement is not eligible for termination.' USING ERRCODE='22023';
  END IF;

  v_old_agreement_status := v_agreement.agreement_status;
  v_old_supplier_status := v_supplier.supplier_status;

  UPDATE public.supplier_agreements
  SET agreement_status='terminated',
      terminated_by_admin_user_id=p_admin_user_id,
      terminated_at=now(),
      termination_note=trim(p_termination_note)
  WHERE id=v_agreement.id RETURNING * INTO v_agreement;

  UPDATE public.suppliers
  SET agreement_status='terminated',
      supplier_status='terminated'
  WHERE id=v_supplier.id RETURNING * INTO v_supplier;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'supplier_governance', 'supplier_agreement',
    v_agreement.id::text, TRUE, NULL,
    'Terminated a supplier participation agreement and disabled the supplier account.',
    jsonb_build_object('agreement_status',v_old_agreement_status,'supplier_status',v_old_supplier_status),
    jsonb_build_object('agreement_status',v_agreement.agreement_status,'supplier_status',v_supplier.supplier_status),
    p_request_id, NULL,
    jsonb_build_object('supplier_id',v_supplier.id,'agreement_reference',v_agreement.agreement_reference)
  );

  RETURN QUERY SELECT v_agreement.id, v_agreement.agreement_status, v_supplier.id, v_supplier.supplier_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_agreement_upload(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_supplier_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_supplier_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_supplier_agreement_atomic(UUID,TEXT,UUID,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.terminate_supplier_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_supplier_agreement_upload_session(
  UUID,UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,BOOLEAN,DATE,TIMESTAMPTZ
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_agreement_upload(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_supplier_signed_agreement(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_supplier_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_supplier_agreement_atomic(UUID,TEXT,UUID,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.terminate_supplier_agreement_atomic(UUID,TEXT,UUID,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.supplier_agreements IS
'Private versioned supplier participation agreements. A supplier is not active until a signed agreement has been independently verified and an explicit activation RPC succeeds.';
COMMENT ON TABLE public.supplier_agreement_upload_sessions IS
'Private idempotent sessions for server-validated PDF uploads of issued and supplier-signed agreement documents.';

COMMIT;
