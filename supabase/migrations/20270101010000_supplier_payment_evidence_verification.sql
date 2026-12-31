-- Stage 9.5.194 — private supplier payment evidence and independent verification.
-- A payment remains a recorded ledger entry only after matching evidence is verified.
BEGIN;

ALTER TABLE public.supplier_activity_events DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events ADD CONSTRAINT supplier_activity_events_event_type_check CHECK(event_type IN(
 'supplier_created','verification_case_opened','verification_submitted','verification_decided',
 'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
 'supplier_activated','supplier_suspended','supplier_terminated','member_invited','member_joined','member_revoked',
 'offer_submitted','offer_updated','offer_reviewed','product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
 'verification_evidence_uploaded','verification_evidence_reviewed','procurement_order_acknowledged','procurement_order_dispatched',
 'invoice_submitted','invoice_reviewed','payment_recorded','invoice_document_uploaded','invoice_document_reviewed',
 'invoice_document_access_link_issued','payment_evidence_uploaded','payment_evidence_reviewed','payment_evidence_access_link_issued'
));
ALTER TABLE public.supplier_activity_events DROP CONSTRAINT IF EXISTS supplier_activity_events_target_type_check;
ALTER TABLE public.supplier_activity_events ADD CONSTRAINT supplier_activity_events_target_type_check CHECK(target_type IN(
 'supplier','verification_case','agreement','member','offer','product','import_batch','sync_event',
 'verification_evidence','procurement_order','procurement_invoice','procurement_payment_evidence'
));

CREATE TABLE public.supplier_procurement_payment_evidence(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
 invoice_id uuid NOT NULL REFERENCES public.supplier_procurement_invoices(id) ON DELETE RESTRICT,
 payment_id uuid REFERENCES public.supplier_procurement_payments(id) ON DELETE RESTRICT,
 evidence_reference text NOT NULL UNIQUE,
 external_reference text NOT NULL CHECK(length(btrim(external_reference)) BETWEEN 3 AND 120),
 amount_minor bigint NOT NULL CHECK(amount_minor>0),
 currency_code char(3) NOT NULL,
 original_file_name text NOT NULL CHECK(length(original_file_name) BETWEEN 1 AND 180),
 mime_type text NOT NULL CHECK(mime_type IN('application/pdf','image/jpeg','image/png','image/webp')),
 file_size_bytes bigint NOT NULL CHECK(file_size_bytes BETWEEN 1 AND 10485760),
 sha256_hex text NOT NULL CHECK(sha256_hex ~ '^[a-f0-9]{64}$'),
 storage_bucket text NOT NULL DEFAULT 'rewario-supplier-payment-evidence-private' CHECK(storage_bucket='rewario-supplier-payment-evidence-private'),
 storage_object_path text NOT NULL UNIQUE,
 evidence_status text NOT NULL DEFAULT 'pending_review' CHECK(evidence_status IN('pending_review','verified','rejected')),
 uploaded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
 reviewed_at timestamptz,
 review_note text,
 CHECK((evidence_status='pending_review' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR(evidence_status IN('verified','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE INDEX supplier_payment_evidence_invoice_idx ON public.supplier_procurement_payment_evidence(invoice_id,uploaded_at DESC);
CREATE INDEX supplier_payment_evidence_payment_idx ON public.supplier_procurement_payment_evidence(payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX supplier_payment_evidence_external_ref_idx ON public.supplier_procurement_payment_evidence(supplier_id,external_reference) WHERE evidence_status<>'rejected';
ALTER TABLE public.supplier_procurement_payment_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_procurement_payment_evidence FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_procurement_payment_evidence TO service_role;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('rewario-supplier-payment-evidence-private','rewario-supplier-payment-evidence-private',false,10485760,
 ARRAY['application/pdf','image/jpeg','image/png','image/webp'])
ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=10485760,
 allowed_mime_types=ARRAY['application/pdf','image/jpeg','image/png','image/webp'];
DROP POLICY IF EXISTS rewar_payment_evidence_service_select ON storage.objects;
DROP POLICY IF EXISTS rewar_payment_evidence_service_insert ON storage.objects;
DROP POLICY IF EXISTS rewar_payment_evidence_service_update ON storage.objects;
DROP POLICY IF EXISTS rewar_payment_evidence_service_delete ON storage.objects;
CREATE POLICY rewar_payment_evidence_service_select ON storage.objects FOR SELECT TO service_role USING(bucket_id='rewario-supplier-payment-evidence-private');
CREATE POLICY rewar_payment_evidence_service_insert ON storage.objects FOR INSERT TO service_role WITH CHECK(bucket_id='rewario-supplier-payment-evidence-private');
CREATE POLICY rewar_payment_evidence_service_update ON storage.objects FOR UPDATE TO service_role USING(bucket_id='rewario-supplier-payment-evidence-private') WITH CHECK(bucket_id='rewario-supplier-payment-evidence-private');
CREATE POLICY rewar_payment_evidence_service_delete ON storage.objects FOR DELETE TO service_role USING(bucket_id='rewario-supplier-payment-evidence-private');

CREATE OR REPLACE FUNCTION public.register_supplier_payment_evidence(
 p_actor_user_id uuid,p_supplier_id uuid,p_invoice_id uuid,p_external_reference text,p_amount_minor bigint,
 p_file_name text,p_mime_type text,p_file_size_bytes bigint,p_sha256_hex text,p_storage_object_path text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_invoice public.supplier_procurement_invoices%ROWTYPE; v_id uuid;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_supplier_id IS NULL OR p_invoice_id IS NULL OR p_external_reference IS NULL
 OR length(btrim(p_external_reference)) NOT BETWEEN 3 AND 120 OR p_amount_minor IS NULL OR p_amount_minor<=0
 OR p_file_name IS NULL OR length(p_file_name) NOT BETWEEN 1 AND 180
 OR p_mime_type IS NULL OR p_mime_type NOT IN('application/pdf','image/jpeg','image/png','image/webp')
 OR p_file_size_bytes IS NULL OR p_file_size_bytes NOT BETWEEN 1 AND 10485760
 OR p_sha256_hex IS NULL OR p_sha256_hex !~ '^[a-f0-9]{64} ('^supplier-payments/'||p_supplier_id::text||'/'||p_invoice_id::text||'/[0-9a-f-]{36}$') THEN
  RAISE EXCEPTION 'Supplier payment evidence details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN('approved','partially_paid') THEN RAISE EXCEPTION 'Evidence must reference an approved invoice for this supplier.' USING ERRCODE='55000'; END IF;
 INSERT INTO public.supplier_procurement_payment_evidence(
  supplier_id,invoice_id,evidence_reference,external_reference,amount_minor,currency_code,
  original_file_name,mime_type,file_size_bytes,sha256_hex,storage_object_path,uploaded_by
 ) VALUES(p_supplier_id,p_invoice_id,'RWP-EV-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),
  btrim(p_external_reference),p_amount_minor,v_invoice.currency_code,p_file_name,p_mime_type,p_file_size_bytes,
  p_sha256_hex,p_storage_object_path,p_actor_user_id) RETURNING id INTO v_id;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_evidence_uploaded','procurement_payment_evidence',v_id,
  jsonb_build_object('invoice_id',p_invoice_id,'external_reference',btrim(p_external_reference),
   'amount_minor',p_amount_minor,'sha256',p_sha256_hex));
 RETURN v_id;
END
$function$;
REVOKE ALL ON FUNCTION public.register_supplier_payment_evidence(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.register_supplier_payment_evidence(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_payment_evidence_atomic(
 p_actor_user_id uuid,p_evidence_id uuid,p_decision text,p_note text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_doc public.supplier_procurement_payment_evidence%ROWTYPE;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_evidence_id IS NULL OR p_decision NOT IN('verify','reject')
 OR(p_decision='reject' AND length(btrim(COALESCE(p_note,'')))<5) OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Payment evidence review details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_doc FROM public.supplier_procurement_payment_evidence WHERE id=p_evidence_id FOR UPDATE;
 IF NOT FOUND OR v_doc.evidence_status<>'pending_review' THEN
  RAISE EXCEPTION 'Payment evidence is not awaiting review.' USING ERRCODE='55000';
 END IF;
 IF v_doc.uploaded_by=p_actor_user_id THEN
  RAISE EXCEPTION 'The payment evidence uploader cannot review their own upload.' USING ERRCODE='42501';
 END IF;
 UPDATE public.supplier_procurement_payment_evidence SET evidence_status=CASE WHEN p_decision='verify' THEN 'verified' ELSE 'rejected' END,
  reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),'')
 WHERE id=v_doc.id RETURNING * INTO v_doc;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_doc.supplier_id,p_actor_user_id,'payment_evidence_reviewed','procurement_payment_evidence',v_doc.id,
  jsonb_build_object('decision',p_decision,'invoice_id',v_doc.invoice_id,'external_reference',v_doc.external_reference,'sha256',v_doc.sha256_hex));
 RETURN jsonb_build_object('evidence_id',v_doc.id,'status',v_doc.evidence_status,'invoice_id',v_doc.invoice_id);
END
$function$;
REVOKE ALL ON FUNCTION public.review_supplier_payment_evidence_atomic(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_payment_evidence_atomic(uuid,uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_supplier_payment_evidence_before_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_evidence public.supplier_procurement_payment_evidence%ROWTYPE;
BEGIN
 SELECT * INTO v_evidence FROM public.supplier_procurement_payment_evidence
 WHERE supplier_id=NEW.supplier_id AND external_reference=NEW.external_reference
  AND amount_minor=NEW.amount_minor AND currency_code=NEW.currency_code
  AND evidence_status='verified' AND payment_id IS NULL
 FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'Independently verified matching payment evidence is required before recording settlement.' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.guard_supplier_payment_evidence_before_insert() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER supplier_payment_requires_verified_evidence
 BEFORE INSERT ON public.supplier_procurement_payments
 FOR EACH ROW EXECUTE FUNCTION public.guard_supplier_payment_evidence_before_insert();

CREATE OR REPLACE FUNCTION public.attach_supplier_payment_evidence_after_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
BEGIN
 UPDATE public.supplier_procurement_payment_evidence SET payment_id=NEW.id
 WHERE supplier_id=NEW.supplier_id AND external_reference=NEW.external_reference
  AND amount_minor=NEW.amount_minor AND currency_code=NEW.currency_code
  AND evidence_status='verified' AND payment_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified payment evidence could not be attached to the settlement.' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.attach_supplier_payment_evidence_after_insert() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER supplier_payment_attach_verified_evidence
 AFTER INSERT ON public.supplier_procurement_payments
 FOR EACH ROW EXECUTE FUNCTION public.attach_supplier_payment_evidence_after_insert();

COMMIT;

 OR p_storage_object_path IS NULL OR p_storage_object_path !~ ('^supplier-payments/'||p_supplier_id::text||'/'||p_invoice_id::text||'/[0-9a-f-]{36}$') THEN
  RAISE EXCEPTION 'Supplier payment evidence details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN('approved','partially_paid') OR v_invoice.currency_code<>(
  SELECT currency_code FROM public.supplier_procurement_invoices WHERE id=p_invoice_id
 ) THEN RAISE EXCEPTION 'Evidence must reference an approved invoice for this supplier.' USING ERRCODE='55000'; END IF;
 INSERT INTO public.supplier_procurement_payment_evidence(
  supplier_id,invoice_id,evidence_reference,external_reference,amount_minor,currency_code,
  original_file_name,mime_type,file_size_bytes,sha256_hex,storage_object_path,uploaded_by
 ) VALUES(p_supplier_id,p_invoice_id,'RWP-EV-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),
  btrim(p_external_reference),p_amount_minor,v_invoice.currency_code,p_file_name,p_mime_type,p_file_size_bytes,
  p_sha256_hex,p_storage_object_path,p_actor_user_id) RETURNING id INTO v_id;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_evidence_uploaded','procurement_payment_evidence',v_id,
  jsonb_build_object('invoice_id',p_invoice_id,'external_reference',btrim(p_external_reference),
   'amount_minor',p_amount_minor,'sha256',p_sha256_hex));
 RETURN v_id;
END
$function$;
REVOKE ALL ON FUNCTION public.register_supplier_payment_evidence(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.register_supplier_payment_evidence(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_payment_evidence_atomic(
 p_actor_user_id uuid,p_evidence_id uuid,p_decision text,p_note text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_doc public.supplier_procurement_payment_evidence%ROWTYPE;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_evidence_id IS NULL OR p_decision NOT IN('verify','reject')
 OR(p_decision='reject' AND length(btrim(COALESCE(p_note,'')))<5) OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Payment evidence review details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_doc FROM public.supplier_procurement_payment_evidence WHERE id=p_evidence_id FOR UPDATE;
 IF NOT FOUND OR v_doc.evidence_status<>'pending_review' THEN
  RAISE EXCEPTION 'Payment evidence is not awaiting review.' USING ERRCODE='55000';
 END IF;
 IF v_doc.uploaded_by=p_actor_user_id THEN
  RAISE EXCEPTION 'The payment evidence uploader cannot review their own upload.' USING ERRCODE='42501';
 END IF;
 UPDATE public.supplier_procurement_payment_evidence SET evidence_status=CASE WHEN p_decision='verify' THEN 'verified' ELSE 'rejected' END,
  reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),'')
 WHERE id=v_doc.id RETURNING * INTO v_doc;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_doc.supplier_id,p_actor_user_id,'payment_evidence_reviewed','procurement_payment_evidence',v_doc.id,
  jsonb_build_object('decision',p_decision,'invoice_id',v_doc.invoice_id,'external_reference',v_doc.external_reference,'sha256',v_doc.sha256_hex));
 RETURN jsonb_build_object('evidence_id',v_doc.id,'status',v_doc.evidence_status,'invoice_id',v_doc.invoice_id);
END
$function$;
REVOKE ALL ON FUNCTION public.review_supplier_payment_evidence_atomic(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_payment_evidence_atomic(uuid,uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_supplier_payment_evidence_before_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_evidence public.supplier_procurement_payment_evidence%ROWTYPE;
BEGIN
 SELECT * INTO v_evidence FROM public.supplier_procurement_payment_evidence
 WHERE supplier_id=NEW.supplier_id AND external_reference=NEW.external_reference
  AND amount_minor=NEW.amount_minor AND currency_code=NEW.currency_code
  AND evidence_status='verified' AND payment_id IS NULL
 FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'Independently verified matching payment evidence is required before recording settlement.' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.guard_supplier_payment_evidence_before_insert() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER supplier_payment_requires_verified_evidence
 BEFORE INSERT ON public.supplier_procurement_payments
 FOR EACH ROW EXECUTE FUNCTION public.guard_supplier_payment_evidence_before_insert();

CREATE OR REPLACE FUNCTION public.attach_supplier_payment_evidence_after_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
BEGIN
 UPDATE public.supplier_procurement_payment_evidence SET payment_id=NEW.id
 WHERE supplier_id=NEW.supplier_id AND external_reference=NEW.external_reference
  AND amount_minor=NEW.amount_minor AND currency_code=NEW.currency_code
  AND evidence_status='verified' AND payment_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified payment evidence could not be attached to the settlement.' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.attach_supplier_payment_evidence_after_insert() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER supplier_payment_attach_verified_evidence
 AFTER INSERT ON public.supplier_procurement_payments
 FOR EACH ROW EXECUTE FUNCTION public.attach_supplier_payment_evidence_after_insert();


-- Require the verified evidence to belong to the exact invoice receiving the allocation.
CREATE OR REPLACE FUNCTION public.record_supplier_procurement_payment_atomic(
 p_actor_user_id uuid,p_supplier_id uuid,p_invoice_id uuid,p_amount_minor bigint,
 p_currency_code text,p_method text,p_external_reference text,p_paid_at timestamptz,
 p_note text,p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
 v_invoice public.supplier_procurement_invoices%ROWTYPE;
 v_payment public.supplier_procurement_payments%ROWTYPE;
 v_evidence public.supplier_procurement_payment_evidence%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE;
 v_paid bigint; v_remaining bigint; v_result jsonb;
BEGIN
 IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_invoice_id IS NULL OR p_amount_minor IS NULL OR p_amount_minor<=0
 OR p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3}
 OR p_external_reference IS NULL OR length(btrim(p_external_reference)) NOT BETWEEN 3 AND 120
 OR p_paid_at IS NULL OR p_paid_at>now()+interval '5 minutes' OR p_idempotency_key IS NULL
 OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$' OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN ('approved','partially_paid') OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 v_remaining:=v_invoice.invoice_total_minor-v_paid;
 IF p_amount_minor>v_remaining THEN RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_evidence FROM public.supplier_procurement_payment_evidence
 WHERE supplier_id=p_supplier_id AND invoice_id=p_invoice_id AND external_reference=btrim(p_external_reference)
  AND amount_minor=p_amount_minor AND currency_code=p_currency_code AND evidence_status='verified' AND payment_id IS NULL
 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Matching independently verified payment evidence for this invoice is required.' USING ERRCODE='55000'; END IF;
 INSERT INTO public.supplier_procurement_payments(payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result,now());
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference,'evidence_id',v_evidence.id));
 RETURN v_result;
END
$function$;

COMMIT;
 OR p_method IS NULL OR p_method NOT IN ('bank_transfer','cash','other')
 OR p_external_reference IS NULL OR length(btrim(p_external_reference)) NOT BETWEEN 3 AND 120
 OR p_paid_at IS NULL OR p_paid_at>now()+interval '5 minutes' OR p_idempotency_key IS NULL
 OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$' OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN ('approved','partially_paid') OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 v_remaining:=v_invoice.invoice_total_minor-v_paid;
 IF p_amount_minor>v_remaining THEN RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_evidence FROM public.supplier_procurement_payment_evidence
 WHERE supplier_id=p_supplier_id AND invoice_id=p_invoice_id AND external_reference=btrim(p_external_reference)
  AND amount_minor=p_amount_minor AND currency_code=p_currency_code AND evidence_status='verified' AND payment_id IS NULL
 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Matching independently verified payment evidence for this invoice is required.' USING ERRCODE='55000'; END IF;
 INSERT INTO public.supplier_procurement_payments(payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result,now());
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference,'evidence_id',v_evidence.id));
 RETURN v_result;
END
$function$;

COMMIT;
