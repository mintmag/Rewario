-- Stage 9.5.186 — private supplier invoice documents and controlled AP review.
-- Supplier invoices are internal finance records. A verified document is not approved for payment
-- until a separately authorised approver records an approval decision.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('manage_supplier_finance', 'Upload and manage private supplier invoice documents.'),
  ('review_supplier_invoices', 'Independently verify or reject supplier invoice documents.'),
  ('approve_supplier_invoices', 'Approve verified supplier invoices for accounts payable.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('super_admin','manage_supplier_finance'),
  ('super_admin','review_supplier_invoices'),
  ('super_admin','approve_supplier_invoices')
ON CONFLICT (role_key, permission_key) DO NOTHING;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('rewario-supplier-invoices-private','rewario-supplier-invoices-private',FALSE,10485760,ARRAY['application/pdf']::text[])
ON CONFLICT (id) DO UPDATE SET
  name=EXCLUDED.name, public=FALSE, file_size_limit=EXCLUDED.file_size_limit,
  allowed_mime_types=EXCLUDED.allowed_mime_types;

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_event_type_check CHECK (event_type IN (
    'supplier_created','verification_case_opened','verification_submitted','verification_decided',
    'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
    'supplier_activated','supplier_suspended','supplier_terminated',
    'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
    'product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
    'verification_evidence_uploaded','verification_evidence_reviewed','procurement_order_acknowledged',
    'supplier_invoice_uploaded','supplier_invoice_verified','supplier_invoice_rejected','supplier_invoice_approved'
  ));

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_target_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_target_type_check CHECK (target_type IN (
    'supplier','verification_case','agreement','member','offer','product','import_batch','sync_event',
    'verification_evidence','procurement_order','supplier_invoice'
  ));

CREATE TABLE IF NOT EXISTS public.supplier_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  procurement_order_id UUID NOT NULL REFERENCES public.surprise_procurement_orders(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL CHECK (length(btrim(invoice_number)) BETWEEN 1 AND 100),
  invoice_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  invoice_status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (invoice_status IN ('submitted','under_review','verified','rejected','approved','paid','void')),
  private_storage_bucket TEXT NOT NULL DEFAULT 'rewario-supplier-invoices-private'
    CHECK (private_storage_bucket='rewario-supplier-invoices-private'),
  private_storage_object_path TEXT NOT NULL UNIQUE
    CHECK (private_storage_object_path ~ '^supplier-invoices/[0-9a-f-]{36}/[0-9a-f-]{36}$'
      AND private_storage_object_path !~ '(^|/)\.\.(/|$)'),
  original_file_name TEXT NOT NULL CHECK (length(btrim(original_file_name)) BETWEEN 1 AND 180),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ,
  verification_note TEXT CHECK (verification_note IS NULL OR length(verification_note)<=1000),
  approved_by_admin_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  approval_note TEXT CHECK (approval_note IS NULL OR length(approval_note)<=1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT supplier_invoice_verification_pair CHECK (
    (invoice_status IN ('submitted','under_review') AND verified_by_admin_user_id IS NULL AND verified_at IS NULL)
    OR (invoice_status IN ('verified','rejected','approved','paid','void') AND verified_by_admin_user_id IS NOT NULL AND verified_at IS NOT NULL)
  ),
  CONSTRAINT supplier_invoice_approval_pair CHECK (
    (invoice_status IN ('approved','paid') AND approved_by_admin_user_id IS NOT NULL AND approved_at IS NOT NULL)
    OR (invoice_status NOT IN ('approved','paid') AND approved_by_admin_user_id IS NULL AND approved_at IS NULL)
  ),
  CONSTRAINT supplier_invoice_unique_supplier_number UNIQUE(supplier_id,invoice_number)
);

CREATE INDEX IF NOT EXISTS supplier_invoices_order_idx
  ON public.supplier_invoices(procurement_order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS supplier_invoices_supplier_status_idx
  ON public.supplier_invoices(supplier_id,invoice_status,created_at DESC);

CREATE TABLE IF NOT EXISTS public.supplier_invoice_upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  procurement_order_id UUID NOT NULL REFERENCES public.surprise_procurement_orders(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL CHECK (length(btrim(invoice_number)) BETWEEN 1 AND 100),
  invoice_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  private_storage_object_path TEXT NOT NULL UNIQUE
    CHECK (private_storage_object_path ~ '^supplier-invoices/[0-9a-f-]{36}/[0-9a-f-]{36}$'),
  original_file_name TEXT NOT NULL CHECK (length(btrim(original_file_name)) BETWEEN 1 AND 180),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  uploaded_by_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  session_status TEXT NOT NULL DEFAULT 'pending' CHECK (session_status IN ('pending','completed','expired','failed')),
  invoice_id UUID REFERENCES public.supplier_invoices(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '20 minutes',
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((session_status='completed' AND invoice_id IS NOT NULL AND completed_at IS NOT NULL)
    OR (session_status<>'completed' AND invoice_id IS NULL AND completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS supplier_invoice_upload_expiry_idx
  ON public.supplier_invoice_upload_sessions(expires_at) WHERE session_status='pending';

ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_invoice_upload_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_invoices,public.supplier_invoice_upload_sessions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_invoices,public.supplier_invoice_upload_sessions TO service_role;

CREATE OR REPLACE FUNCTION public.create_supplier_invoice_upload_session(
  p_admin_user_id UUID,p_idempotency_key UUID,p_payload_hash TEXT,p_supplier_id UUID,
  p_procurement_order_id UUID,p_invoice_number TEXT,p_invoice_date DATE,p_currency_code TEXT,
  p_amount_minor BIGINT,p_file_name TEXT,p_file_size_bytes BIGINT,p_sha256_hex TEXT,p_storage_path TEXT
)
RETURNS TABLE(upload_session_id UUID,storage_object_path TEXT,session_status TEXT,invoice_id UUID,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_order public.surprise_procurement_orders%ROWTYPE; v_inserted INTEGER:=0;
BEGIN
  IF p_admin_user_id IS NULL OR p_idempotency_key IS NULL
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3}$'
    OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_admin_role_snapshot TEXT,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND OR p_admin_role_snapshot IS NULL OR length(btrim(p_admin_role_snapshot))=0 THEN RAISE EXCEPTION 'Supplier invoice upload session or audit context was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'create','supplier_finance','supplier_invoice',v_invoice.id::text,FALSE,NULL,
    'Uploaded a private supplier invoice document.',NULL,
    jsonb_build_object('supplier_id',v_invoice.supplier_id,'procurement_order_id',v_invoice.procurement_order_id,
      'invoice_number',v_invoice.invoice_number,'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor),
    p_request_id,NULL,jsonb_build_object('file_sha256',v_invoice.sha256_hex)
  );
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_admin_role_snapshot TEXT,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(btrim(p_admin_role_snapshot))=0 OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  PERFORM public.record_admin_activity(
    p_reviewer_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'update','supplier_finance','supplier_invoice',v_invoice.id::text,FALSE,NULL,
    'Independently reviewed a supplier invoice document.',NULL,
    jsonb_build_object('supplier_id',v_invoice.supplier_id,'procurement_order_id',v_invoice.procurement_order_id,
      'invoice_number',v_invoice.invoice_number,'decision',p_decision,'note_present',(v_invoice.verification_note IS NOT NULL)),
    p_request_id,NULL,jsonb_build_object('uploader_id',v_invoice.uploaded_by_admin_user_id)
  );
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_admin_role_snapshot TEXT,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(btrim(p_admin_role_snapshot))=0 OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  PERFORM public.record_admin_activity(
    p_approver_user_id,p_admin_role_snapshot,jsonb_build_object('scope_type','global','scope_id','*'),
    'update','supplier_finance','supplier_invoice',v_invoice.id::text,FALSE,NULL,
    'Approved an independently verified supplier invoice for accounts payable.',NULL,
    jsonb_build_object('supplier_id',v_invoice.supplier_id,'procurement_order_id',v_invoice.procurement_order_id,
      'invoice_number',v_invoice.invoice_number,'amount_minor',v_invoice.amount_minor,
      'verified_by',v_invoice.verified_by_admin_user_id,'note_present',(v_invoice.approval_note IS NOT NULL)),
    p_request_id,NULL,jsonb_build_object('uploader_id',v_invoice.uploaded_by_admin_user_id)
  );
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3} OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64} ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_storage_path IS NULL OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
 OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;

    OR p_supplier_id IS NULL OR p_procurement_order_id IS NULL
    OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 1 AND 100
    OR p_invoice_date IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_amount_minor IS NULL OR p_amount_minor<=0
    OR p_file_name IS NULL OR length(btrim(p_file_name)) NOT BETWEEN 1 AND 180
    OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
    OR p_sha256_hex !~ '^[a-f0-9]{64}$'
    OR p_storage_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/[0-9a-f-]{36}$')
  THEN RAISE EXCEPTION 'Invalid supplier invoice upload request.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_procurement_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') THEN
    RAISE EXCEPTION 'A valid submitted supplier procurement order is required.' USING ERRCODE='22023';
  END IF;
  IF v_order.currency_code<>p_currency_code THEN
    RAISE EXCEPTION 'Invoice currency does not match the procurement order.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.supplier_invoice_upload_sessions(
    idempotency_key,payload_hash,supplier_id,procurement_order_id,invoice_number,invoice_date,
    currency_code,amount_minor,private_storage_object_path,original_file_name,file_size_bytes,
    sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    p_idempotency_key,p_payload_hash,p_supplier_id,p_procurement_order_id,btrim(p_invoice_number),
    p_invoice_date,p_currency_code,p_amount_minor,p_storage_path,btrim(p_file_name),p_file_size_bytes,
    p_sha256_hex,p_admin_user_id
  ) ON CONFLICT(idempotency_key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_session.uploaded_by_admin_user_id<>p_admin_user_id OR v_session.payload_hash<>p_payload_hash
    OR v_session.supplier_id<>p_supplier_id OR v_session.procurement_order_id<>p_procurement_order_id THEN
    RAISE EXCEPTION 'Supplier invoice idempotency key conflicts with another request.' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT v_session.id,v_session.private_storage_object_path,v_session.session_status,v_session.invoice_id,v_inserted=1;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_supplier_invoice_upload(
  p_admin_user_id UUID,p_upload_session_id UUID,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT,created BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_session public.supplier_invoice_upload_sessions%ROWTYPE; v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.supplier_invoice_upload_sessions
   WHERE id=p_upload_session_id AND uploaded_by_admin_user_id=p_admin_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice upload session was not found.' USING ERRCODE='22023'; END IF;
  IF v_session.session_status='completed' AND v_session.invoice_id IS NOT NULL THEN
    SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=v_session.invoice_id;
    RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,FALSE; RETURN;
  END IF;
  IF v_session.session_status<>'pending' OR v_session.expires_at<=now() THEN
    RAISE EXCEPTION 'Supplier invoice upload session expired.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.supplier_invoices(
    supplier_id,procurement_order_id,invoice_number,invoice_date,currency_code,amount_minor,
    private_storage_object_path,original_file_name,file_size_bytes,sha256_hex,uploaded_by_admin_user_id
  ) VALUES (
    v_session.supplier_id,v_session.procurement_order_id,v_session.invoice_number,v_session.invoice_date,
    v_session.currency_code,v_session.amount_minor,v_session.private_storage_object_path,
    v_session.original_file_name,v_session.file_size_bytes,v_session.sha256_hex,p_admin_user_id
  ) RETURNING * INTO v_invoice;
  UPDATE public.supplier_invoice_upload_sessions SET session_status='completed',invoice_id=v_invoice.id,completed_at=now()
   WHERE id=v_session.id;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_admin_user_id,'supplier_invoice_uploaded','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'currency_code',v_invoice.currency_code,'amount_minor',v_invoice.amount_minor,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_atomic(
  p_reviewer_user_id UUID,p_invoice_id UUID,p_decision TEXT,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE; v_event TEXT;
BEGIN
  IF p_reviewer_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('verified','rejected')
    OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice review.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'Only unreviewed supplier invoices can be verified or rejected.' USING ERRCODE='55000';
  END IF;
  IF v_invoice.uploaded_by_admin_user_id=p_reviewer_user_id THEN
    RAISE EXCEPTION 'The invoice uploader cannot review the same invoice.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status=p_decision,verified_by_admin_user_id=p_reviewer_user_id,
    verified_at=now(),verification_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  v_event:=CASE WHEN p_decision='verified' THEN 'supplier_invoice_verified' ELSE 'supplier_invoice_rejected' END;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_reviewer_user_id,v_event,'supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'note',v_invoice.verification_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_supplier_invoice_atomic(
  p_approver_user_id UUID,p_invoice_id UUID,p_note TEXT DEFAULT NULL,p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(invoice_id UUID,invoice_status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF p_approver_user_id IS NULL OR p_invoice_id IS NULL OR (p_note IS NOT NULL AND length(p_note)>1000) THEN
    RAISE EXCEPTION 'Invalid supplier invoice approval.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND OR v_invoice.invoice_status<>'verified' OR v_invoice.verified_by_admin_user_id=p_approver_user_id THEN
    RAISE EXCEPTION 'Only independently verified invoices may be approved by a different authorised administrator.' USING ERRCODE='42501';
  END IF;
  UPDATE public.supplier_invoices SET invoice_status='approved',approved_by_admin_user_id=p_approver_user_id,
    approved_at=now(),approval_note=NULLIF(btrim(p_note),''),updated_at=now()
   WHERE id=p_invoice_id RETURNING * INTO v_invoice;
  INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
  VALUES(v_invoice.supplier_id,p_approver_user_id,'supplier_invoice_approved','supplier_invoice',v_invoice.id,
    jsonb_build_object('procurement_order_id',v_invoice.procurement_order_id,'invoice_number',v_invoice.invoice_number,
      'amount_minor',v_invoice.amount_minor,'verified_by',v_invoice.verified_by_admin_user_id,'note',v_invoice.approval_note,'request_id',p_request_id));
  RETURN QUERY SELECT v_invoice.id,v_invoice.invoice_status;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_invoice_upload_session(UUID,UUID,TEXT,UUID,UUID,TEXT,DATE,TEXT,BIGINT,TEXT,BIGINT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_supplier_invoice_upload(UUID,TEXT,UUID,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_supplier_invoice_atomic(UUID,TEXT,UUID,TEXT,TEXT) TO service_role;

COMMENT ON TABLE public.supplier_invoices IS
'Private accounts-payable invoice register. Invoice files remain in private object storage; independent verification is mandatory before approval.';

COMMIT;
