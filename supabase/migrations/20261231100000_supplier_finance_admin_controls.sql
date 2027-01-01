-- Stage 9.5.191 — finance-authorised supplier invoice review and settlement controls.
-- Full clean-stack migration and security smoke verification is required before release.
-- Every privileged finance write rechecks the actor's current global admin permission in PostgreSQL.
BEGIN;

CREATE OR REPLACE FUNCTION public.assert_global_supplier_finance_admin(p_actor_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
BEGIN
  IF p_actor_user_id IS NULL OR NOT (
    EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id=p_actor_user_id
        AND ur.role_key='super_admin'
        AND ur.scope_type='global'
        AND ur.scope_id='*'
    )
    OR EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.role_permissions rp ON rp.role_key=ur.role_key
      WHERE ur.user_id=p_actor_user_id
        AND ur.scope_type='global'
        AND ur.scope_id='*'
        AND rp.permission_key='review_suppliers'
    )
    OR EXISTS (
      SELECT 1
      FROM public.user_permissions up
      WHERE up.user_id=p_actor_user_id
        AND up.permission_key='review_suppliers'
        AND up.scope_type='global'
        AND up.scope_id='*'
        AND (up.expires_at IS NULL OR up.expires_at>clock_timestamp())
    )
  ) THEN
    RAISE EXCEPTION 'Global supplier finance permission is required.' USING ERRCODE='42501';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public.assert_global_supplier_finance_admin(uuid) FROM PUBLIC,anon,authenticated,service_role;

-- The earlier review signature had no idempotency input. Disable it so all future
-- finance review writes use the guarded, idempotent signature below.
REVOKE ALL ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_procurement_invoice_atomic(
 p_actor_user_id uuid,p_invoice_id uuid,p_decision text,p_note text,
 p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
 v_invoice public.supplier_procurement_invoices%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE;
 v_result jsonb;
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
  SELECT 1 FROM public.suppliers s WHERE s.id=v_invoice.supplier_id
   AND s.supplier_status='active' AND s.verification_status='verified' AND s.agreement_status='signed'
 ) THEN RAISE EXCEPTION 'Supplier is not eligible for invoice approval.' USING ERRCODE='55000'; END IF;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN p_decision='approve' THEN 'approved' ELSE 'rejected' END,
  reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),''),
  updated_at=clock_timestamp()
 WHERE id=v_invoice.id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.invoice_status);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,v_invoice.supplier_id,p_actor_user_id,'review_invoice',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_invoice.supplier_id,p_actor_user_id,'invoice_reviewed','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'decision',p_decision,'status',v_invoice.invoice_status));
 RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text) TO service_role;

-- Payment recording remains a ledger entry for an externally completed payment.
-- This RPC does not initiate a transfer and cannot be called without a live admin grant.
CREATE OR REPLACE FUNCTION public.record_supplier_procurement_payment_atomic(
 p_actor_user_id uuid,p_supplier_id uuid,p_invoice_id uuid,p_amount_minor bigint,
 p_currency_code text,p_method text,p_external_reference text,p_paid_at timestamptz,
 p_note text,p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
 v_invoice public.supplier_procurement_invoices%ROWTYPE;
 v_payment public.supplier_procurement_payments%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE;
 v_paid bigint; v_result jsonb;
BEGIN
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 IF p_supplier_id IS NULL OR p_invoice_id IS NULL OR p_amount_minor IS NULL OR p_amount_minor<=0
 OR p_currency_code IS NULL OR length(p_currency_code)<>3 OR p_currency_code !~ '^[A-Z][A-Z][A-Z]'
 OR p_method IS NULL OR p_method NOT IN ('bank_transfer','cash','other')
 OR p_external_reference IS NULL OR length(btrim(p_external_reference)) NOT BETWEEN 3 AND 120
 OR p_paid_at IS NULL OR p_paid_at>now()+interval '5 minutes'
 OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR length(p_payload_hash)<>64
 OR p_payload_hash !~ '^[a-f0-9]+' OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;
 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;

 OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Supplier payment details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices
 WHERE id=p_invoice_id AND supplier_id=p_supplier_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice was not found.' USING ERRCODE='P0002'; END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
   OR v_existing.action_type<>'record_payment' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Payment idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 IF v_invoice.invoice_status NOT IN ('approved','partially_paid')
 OR v_invoice.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Only an approved invoice in the same currency can receive a payment allocation.' USING ERRCODE='55000';
 END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 IF p_amount_minor>v_invoice.invoice_total_minor-v_paid THEN
  RAISE EXCEPTION 'Payment allocation exceeds the outstanding invoice balance.' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.supplier_procurement_payments
  (payment_reference,supplier_id,currency_code,amount_minor,payment_method,external_reference,paid_at,recorded_by,payment_note)
 VALUES('RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_currency_code,
  p_amount_minor,p_method,btrim(p_external_reference),p_paid_at,p_actor_user_id,NULLIF(btrim(p_note),''))
 RETURNING * INTO v_payment;
 INSERT INTO public.supplier_procurement_payment_allocations(payment_id,invoice_id,supplier_id,amount_minor)
 VALUES(v_payment.id,p_invoice_id,p_supplier_id,p_amount_minor);
 SELECT COALESCE(sum(amount_minor),0) INTO v_paid
 FROM public.supplier_procurement_payment_allocations WHERE invoice_id=p_invoice_id;
 UPDATE public.supplier_procurement_invoices
 SET invoice_status=CASE WHEN v_paid>=invoice_total_minor THEN 'paid' ELSE 'partially_paid' END,
  updated_at=clock_timestamp()
 WHERE id=p_invoice_id RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('payment_id',v_payment.id,'payment_reference',v_payment.payment_reference,
  'invoice_id',v_invoice.id,'invoice_status',v_invoice.invoice_status,'paid_minor',v_paid,
  'outstanding_minor',v_invoice.invoice_total_minor-v_paid);
 INSERT INTO public.supplier_finance_action_requests
  (idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,result)
 VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'record_payment',p_payload_hash,v_result);
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,'payment_recorded','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,
   'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;
