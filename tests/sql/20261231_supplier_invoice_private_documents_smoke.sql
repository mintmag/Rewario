-- Stage 9.5.192 — private supplier invoice document security and approval gate.
DO $test$
DECLARE v_review text; v_register regprocedure; v_doc_review regprocedure;
BEGIN
 IF to_regclass('public.supplier_procurement_invoice_documents') IS NULL THEN
  RAISE EXCEPTION 'Supplier invoice document metadata table is missing.';
 END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_invoice_documents'::regclass)
 OR has_table_privilege('authenticated','public.supplier_procurement_invoice_documents','SELECT')
 OR has_table_privilege('anon','public.supplier_procurement_invoice_documents','SELECT') THEN
  RAISE EXCEPTION 'Supplier invoice document metadata is not private.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='rewario-supplier-invoice-private' AND public=false AND file_size_limit=10485760 AND allowed_mime_types=ARRAY['application/pdf']) THEN
  RAISE EXCEPTION 'Supplier invoice document bucket must be private and PDF-only.';
 END IF;
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects'
  AND policyname IN ('rewar_invoice_docs_service_only_select','rewar_invoice_docs_service_only_insert','rewar_invoice_docs_service_only_update','rewar_invoice_docs_service_only_delete')
  AND roles=ARRAY['service_role']::name[])<>4 THEN
  RAISE EXCEPTION 'Supplier invoice storage must be accessible only through the trusted service role.';
 END IF;
 v_register:=to_regprocedure('public.register_supplier_invoice_document(uuid,uuid,uuid,text,bigint,text,text)');
 v_doc_review:=to_regprocedure('public.review_supplier_invoice_document_atomic(uuid,uuid,text,text)');
 IF v_register IS NULL OR v_doc_review IS NULL
 OR NOT has_function_privilege('service_role',v_register,'EXECUTE')
 OR has_function_privilege('authenticated',v_register,'EXECUTE')
 OR NOT has_function_privilege('service_role',v_doc_review,'EXECUTE')
 OR has_function_privilege('authenticated',v_doc_review,'EXECUTE') THEN
  RAISE EXCEPTION 'Invoice document RPC privilege boundary is invalid.';
 END IF;
 SELECT pg_get_functiondef('public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text)'::regprocedure) INTO v_review;
 IF position('supplier_procurement_invoice_documents' IN v_review)=0
 OR position($needle$document_status='verified'$needle$ IN v_review)=0
 OR position('latest.uploaded_at DESC' IN v_review)=0
 OR position('assert_global_supplier_finance_admin' IN v_review)=0 THEN
  RAISE EXCEPTION 'Invoice approval is not gated on verified supporting documents and current finance permission.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.supplier_activity_events'::regclass AND conname='supplier_activity_events_event_type_check'
  AND position('invoice_document_access_link_issued' IN pg_get_constraintdef(oid))>0) THEN
  RAISE EXCEPTION 'Supplier invoice document audit event constraint is missing.';
 END IF;
 IF position('uploaded_by=p_actor_user_id' IN pg_get_functiondef(v_doc_review))=0 THEN
  RAISE EXCEPTION 'Invoice document uploader must not review their own upload.';
 END IF;
END;
$test$;
