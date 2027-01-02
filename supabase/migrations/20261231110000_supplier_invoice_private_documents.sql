-- Stage 9.5.192 — private supplier invoice documents and finance verification.
BEGIN;

ALTER TABLE public.supplier_activity_events DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events ADD CONSTRAINT supplier_activity_events_event_type_check CHECK (event_type IN (
 'supplier_created','verification_case_opened','verification_submitted','verification_decided',
 'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
 'supplier_activated','supplier_suspended','supplier_terminated',
 'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
 'product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
 'verification_evidence_uploaded','verification_evidence_reviewed',
 'procurement_order_acknowledged','procurement_order_dispatched',
 'invoice_submitted','invoice_reviewed','payment_recorded',
 'invoice_document_uploaded','invoice_document_reviewed','invoice_document_access_link_issued'
));

CREATE TABLE public.supplier_procurement_invoice_documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 invoice_id uuid NOT NULL REFERENCES public.supplier_procurement_invoices(id) ON DELETE RESTRICT,
 supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
 document_reference text NOT NULL UNIQUE,
 original_file_name text NOT NULL CHECK(length(original_file_name) BETWEEN 1 AND 180),
 mime_type text NOT NULL CHECK(mime_type='application/pdf'),
 file_size_bytes bigint NOT NULL CHECK(file_size_bytes BETWEEN 1 AND 10485760),
 sha256_hex text NOT NULL CHECK(sha256_hex ~ '^[a-f0-9]{64}$'),
 storage_bucket text NOT NULL DEFAULT 'rewario-supplier-invoice-private' CHECK(storage_bucket='rewario-supplier-invoice-private'),
 storage_object_path text NOT NULL UNIQUE,
 document_status text NOT NULL DEFAULT 'pending_review' CHECK(document_status IN ('pending_review','verified','rejected')),
 uploaded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
 reviewed_at timestamptz,
 review_note text,
 CHECK((document_status='pending_review' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (document_status IN ('verified','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX supplier_invoice_documents_invoice_idx
 ON public.supplier_procurement_invoice_documents(invoice_id,uploaded_at DESC);
ALTER TABLE public.supplier_procurement_invoice_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_procurement_invoice_documents FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_procurement_invoice_documents TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('rewario-supplier-invoice-private','rewario-supplier-invoice-private',false,10485760,ARRAY['application/pdf'])
ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=10485760,allowed_mime_types=ARRAY['application/pdf'];

DROP POLICY IF EXISTS rewar_invoice_docs_service_only_select ON storage.objects;
DROP POLICY IF EXISTS rewar_invoice_docs_service_only_insert ON storage.objects;
DROP POLICY IF EXISTS rewar_invoice_docs_service_only_update ON storage.objects;
DROP POLICY IF EXISTS rewar_invoice_docs_service_only_delete ON storage.objects;
CREATE POLICY rewar_invoice_docs_service_only_select ON storage.objects FOR SELECT TO service_role
 USING(bucket_id='rewario-supplier-invoice-private');
CREATE POLICY rewar_invoice_docs_service_only_insert ON storage.objects FOR INSERT TO service_role
 WITH CHECK(bucket_id='rewario-supplier-invoice-private');
CREATE POLICY rewar_invoice_docs_service_only_update ON storage.objects FOR UPDATE TO service_role
 USING(bucket_id='rewario-supplier-invoice-private') WITH CHECK(bucket_id='rewario-supplier-invoice-private');
CREATE POLICY rewar_invoice_docs_service_only_delete ON storage.objects FOR DELETE TO service_role
 USING(bucket_id='rewario-supplier-invoice-private');

CREATE OR REPLACE FUNCTION public.register_supplier_invoice_document(
 p_actor_user_id uuid,p_supplier_id uuid,p_invoice_id uuid,p_file_name text,
 p_file_size_bytes bigint,p_sha256_hex text,p_storage_object_path text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_member public.supplier_members%ROWTYPE; v_invoice public.supplier_procurement_invoices%ROWTYPE; v_id uuid;
BEGIN
 IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_invoice_id IS NULL
 OR p_file_name IS NULL OR length(p_file_name) NOT BETWEEN 1 AND 180
 OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
 OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64}$'
 OR p_storage_object_path IS NULL OR p_storage_object_path !~ ('^supplier-invoices/'||p_supplier_id::text||'/'||p_invoice_id::text||'/[0-9a-f-]{36}$') THEN
  RAISE EXCEPTION 'Supplier invoice document details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_member FROM public.supplier_members
 WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR SHARE;
 IF NOT FOUND OR NOT (v_member.member_role IN ('owner','manager') OR v_member.can_manage_prices IS TRUE) THEN
  RAISE EXCEPTION 'An authorised supplier finance role is required.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
  RAISE EXCEPTION 'Only an invoice awaiting review can receive supporting documents.' USING ERRCODE='55000';
 END IF;
 INSERT INTO public.supplier_procurement_invoice_documents(
  invoice_id,supplier_id,document_reference,original_file_name,file_size_bytes,sha256_hex,storage_object_path,uploaded_by
 ) VALUES(p_invoice_id,p_supplier_id,'RWD-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),
  p_file_name,p_file_size_bytes,p_sha256_hex,p_storage_object_path,p_actor_user_id)
 RETURNING id INTO v_id;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'invoice_document_uploaded','procurement_invoice',p_invoice_id,
  jsonb_build_object('document_id',v_id,'sha256',p_sha256_hex,'file_size_bytes',p_file_size_bytes));
 RETURN v_id;
END
$function$;
REVOKE ALL ON FUNCTION public.register_supplier_invoice_document(uuid,uuid,uuid,text,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.register_supplier_invoice_document(uuid,uuid,uuid,text,bigint,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_invoice_document_atomic(
 p_actor_user_id uuid,p_document_id uuid,p_decision text,p_note text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_doc public.supplier_procurement_invoice_documents%ROWTYPE;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_document_id IS NULL OR p_decision NOT IN ('verify','reject')
 OR (p_decision='reject' AND length(btrim(COALESCE(p_note,'')))<5)
 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Invoice document review details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_doc FROM public.supplier_procurement_invoice_documents WHERE id=p_document_id FOR UPDATE;
 IF NOT FOUND OR v_doc.document_status<>'pending_review' THEN
  RAISE EXCEPTION 'Invoice document is not awaiting review.' USING ERRCODE='55000';
 END IF;
 IF v_doc.uploaded_by=p_actor_user_id THEN
  RAISE EXCEPTION 'The invoice document uploader cannot verify or reject their own upload.' USING ERRCODE='42501';
 END IF;
 UPDATE public.supplier_procurement_invoice_documents
 SET document_status=CASE WHEN p_decision='verify' THEN 'verified' ELSE 'rejected' END,
  reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),'')
 WHERE id=v_doc.id RETURNING * INTO v_doc;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_doc.supplier_id,p_actor_user_id,'invoice_document_reviewed','procurement_invoice',v_doc.invoice_id,
  jsonb_build_object('document_id',v_doc.id,'decision',p_decision,'sha256',v_doc.sha256_hex));
 RETURN jsonb_build_object('document_id',v_doc.id,'status',v_doc.document_status,'invoice_id',v_doc.invoice_id);
END
$function$;
REVOKE ALL ON FUNCTION public.review_supplier_invoice_document_atomic(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_invoice_document_atomic(uuid,uuid,text,text) TO service_role;

-- Approval requires at least one verified private PDF; a pending or rejected file is insufficient.
CREATE OR REPLACE FUNCTION public.review_supplier_procurement_invoice_atomic(
 p_actor_user_id uuid,p_invoice_id uuid,p_decision text,p_note text,
 p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_invoice public.supplier_procurement_invoices%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE; v_result jsonb;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_invoice_id IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject')
 OR (p_decision='reject' AND length(btrim(COALESCE(p_note,'')))<5)
 OR length(COALESCE(p_note,''))>2000 OR p_idempotency_key IS NULL
 OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$' THEN
  RAISE EXCEPTION 'Invoice review details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices WHERE id=p_invoice_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>v_invoice.supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'review_invoice' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Invoice review idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
  RAISE EXCEPTION 'Invoice is not awaiting review.' USING ERRCODE='55000';
 END IF;
 IF p_decision='approve' AND NOT EXISTS(
  SELECT 1 FROM public.supplier_procurement_invoice_documents d
  WHERE d.invoice_id=v_invoice.id AND d.document_status='verified'
   AND d.id=(SELECT latest.id FROM public.supplier_procurement_invoice_documents latest
    WHERE latest.invoice_id=v_invoice.id ORDER BY latest.uploaded_at DESC,latest.id DESC LIMIT 1)
 ) THEN
  RAISE EXCEPTION 'A verified supplier invoice PDF is required before approval.' USING ERRCODE='55000';
 END IF;
 IF p_decision='approve' AND NOT EXISTS(
  SELECT 1 FROM public.suppliers s WHERE s.id=v_invoice.supplier_id
   AND s.supplier_status='active' AND s.verification_status='verified' AND s.agreement_status='signed'
 ) THEN RAISE EXCEPTION 'Supplier is not eligible for invoice approval.' USING ERRCODE='55000'; END IF;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN p_decision='approve' THEN 'approved' ELSE 'rejected' END,
  reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),''),updated_at=clock_timestamp()
 WHERE id=v_invoice.id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.invoice_status);
 INSERT INTO public.supplier_finance_action_requests(idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,v_invoice.supplier_id,p_actor_user_id,'review_invoice',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_invoice.supplier_id,p_actor_user_id,'invoice_reviewed','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'decision',p_decision,'status',v_invoice.invoice_status));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text) TO service_role;

COMMIT;
