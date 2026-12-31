-- Stage 9.5.194 — private supplier payment evidence security and settlement gate.
DO $test$
DECLARE v_register regprocedure; v_review regprocedure; v_guard regprocedure; v_def text;
BEGIN
 IF to_regclass('public.supplier_procurement_payment_evidence') IS NULL THEN RAISE EXCEPTION 'Private payment evidence metadata table is missing.'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_payment_evidence'::regclass)
 OR has_table_privilege('authenticated','public.supplier_procurement_payment_evidence','SELECT')
 OR has_table_privilege('anon','public.supplier_procurement_payment_evidence','SELECT') THEN
  RAISE EXCEPTION 'Payment evidence metadata is not private.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='rewario-supplier-payment-evidence-private' AND public=false AND file_size_limit=10485760
  AND allowed_mime_types=ARRAY['application/pdf','image/jpeg','image/png','image/webp']) THEN
  RAISE EXCEPTION 'Payment evidence bucket must be private with the approved MIME types and 10 MB limit.';
 END IF;
 v_register:=to_regprocedure('public.register_supplier_payment_evidence(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text)');
 v_review:=to_regprocedure('public.review_supplier_payment_evidence_atomic(uuid,uuid,text,text)');
 v_guard:=to_regprocedure('public.guard_supplier_payment_evidence_before_insert()');
 IF v_register IS NULL OR v_review IS NULL OR v_guard IS NULL
 OR NOT has_function_privilege('service_role',v_register,'EXECUTE')
 OR has_function_privilege('authenticated',v_register,'EXECUTE')
 OR NOT has_function_privilege('service_role',v_review,'EXECUTE')
 OR has_function_privilege('authenticated',v_review,'EXECUTE') THEN
  RAISE EXCEPTION 'Payment evidence RPC privilege boundary is invalid.';
 END IF;
 v_def:=pg_get_functiondef(v_guard);
 IF position('evidence_status=''verified''' IN v_def)=0 OR position('external_reference=NEW.external_reference' IN v_def)=0
 OR position('amount_minor=NEW.amount_minor' IN v_def)=0 THEN
  RAISE EXCEPTION 'Payment insertion is not gated on matching verified evidence.';
 END IF;
 IF position('uploaded_by=p_actor_user_id' IN pg_get_functiondef(v_review))=0 THEN
  RAISE EXCEPTION 'Payment evidence maker-checker rule is missing.';
 END IF;
 IF position('invoice_id=p_invoice_id' IN pg_get_functiondef('public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text)'::regprocedure))=0 THEN
  RAISE EXCEPTION 'Verified evidence is not bound to the exact invoice receiving payment.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='supplier_payment_evidence_external_ref_idx' AND indexdef LIKE '%WHERE (evidence_status <> ''rejected''::text)%') THEN
  RAISE EXCEPTION 'Rejected payment evidence cannot be replaced with the same external reference.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.supplier_procurement_payments'::regclass
  AND tgname='supplier_payment_requires_verified_evidence' AND NOT tgisinternal)
 OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.supplier_procurement_payments'::regclass
  AND tgname='supplier_payment_attach_verified_evidence' AND NOT tgisinternal) THEN
  RAISE EXCEPTION 'Payment settlement evidence gates are not attached to the payment ledger.';
 END IF;
 RAISE NOTICE 'Private payment evidence, independent review and settlement gates verified.';
END;
$test$;
