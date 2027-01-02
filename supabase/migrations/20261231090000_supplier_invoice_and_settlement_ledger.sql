-- Stage 9.5.190 — supplier invoice submission and accounts-payable settlement ledger.
-- Supplier invoice records are claims; only Rewario finance approval and recorded payment
-- allocations change the payable/settled position. Gift checkout payments are unrelated.
BEGIN;

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_event_type_check CHECK (event_type IN (
    'supplier_created','verification_case_opened','verification_submitted','verification_decided',
    'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
    'supplier_activated','supplier_suspended','supplier_terminated',
    'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
    'product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
    'verification_evidence_uploaded','verification_evidence_reviewed',
    'procurement_order_acknowledged','procurement_order_dispatched',
    'invoice_submitted','invoice_reviewed','payment_recorded'
  ));
ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_target_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_target_type_check CHECK (target_type IN (
    'supplier','verification_case','agreement','member','offer','product','import_batch','sync_event',
    'verification_evidence','procurement_order','procurement_invoice'
  ));

CREATE TABLE public.supplier_procurement_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_reference text NOT NULL UNIQUE,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  procurement_order_id uuid NOT NULL REFERENCES public.surprise_procurement_orders(id) ON DELETE RESTRICT,
  supplier_invoice_number text NOT NULL,
  invoice_date date NOT NULL,
  due_date date,
  currency_code char(3) NOT NULL,
  invoice_total_minor bigint NOT NULL CHECK (invoice_total_minor > 0),
  invoice_note text,
  invoice_status text NOT NULL DEFAULT 'submitted'
    CHECK (invoice_status IN ('submitted','under_review','approved','rejected','partially_paid','paid')),
  submitted_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (supplier_id,supplier_invoice_number),
  CHECK ((invoice_status IN ('approved','rejected','partially_paid','paid') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
      OR (invoice_status IN ('submitted','under_review') AND reviewed_by IS NULL AND reviewed_at IS NULL))
);
CREATE INDEX supplier_procurement_invoice_supplier_idx
  ON public.supplier_procurement_invoices(supplier_id,created_at DESC);
CREATE INDEX supplier_procurement_invoice_order_idx
  ON public.supplier_procurement_invoices(procurement_order_id,created_at DESC);
ALTER TABLE public.supplier_procurement_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_procurement_invoices FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_procurement_invoices TO service_role;

CREATE TABLE public.supplier_procurement_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_reference text NOT NULL UNIQUE,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  currency_code char(3) NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('bank_transfer','cash','other')),
  external_reference text NOT NULL,
  paid_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  payment_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (supplier_id,external_reference)
);
CREATE INDEX supplier_procurement_payment_supplier_idx
  ON public.supplier_procurement_payments(supplier_id,paid_at DESC);
ALTER TABLE public.supplier_procurement_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_procurement_payments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_procurement_payments TO service_role;

CREATE TABLE public.supplier_procurement_payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.supplier_procurement_payments(id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES public.supplier_procurement_invoices(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(payment_id,invoice_id)
);
CREATE INDEX supplier_payment_allocation_invoice_idx
  ON public.supplier_procurement_payment_allocations(invoice_id,created_at);
ALTER TABLE public.supplier_procurement_payment_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_procurement_payment_allocations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_procurement_payment_allocations TO service_role;

CREATE TABLE public.supplier_finance_action_requests (
  idempotency_key uuid PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_type text NOT NULL CHECK (action_type IN ('submit_invoice','review_invoice','record_payment')),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.supplier_finance_action_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_finance_action_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.supplier_finance_action_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_supplier_procurement_invoice_atomic(
  p_actor_user_id uuid,p_supplier_id uuid,p_order_id uuid,p_invoice_number text,
  p_invoice_date date,p_due_date date,p_currency_code text,p_total_minor bigint,
  p_note text,p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_member public.supplier_members%ROWTYPE; v_supplier public.suppliers%ROWTYPE;
 v_order public.surprise_procurement_orders%ROWTYPE; v_invoice public.supplier_procurement_invoices%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE; v_result jsonb;
BEGIN
 IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_order_id IS NULL OR p_idempotency_key IS NULL
 OR p_payload_hash !~ '^[a-f0-9]{64}$' OR p_invoice_number IS NULL OR length(btrim(p_invoice_number)) NOT BETWEEN 2 AND 100
 OR p_invoice_date IS NULL OR p_invoice_date>CURRENT_DATE OR (p_due_date IS NOT NULL AND p_due_date<p_invoice_date)
 OR p_currency_code IS NULL OR p_currency_code !~ '^[A-Z]{3}$' OR p_total_minor IS NULL OR p_total_minor<=0
 OR (p_note IS NOT NULL AND length(btrim(p_note))>2000) THEN
  RAISE EXCEPTION 'Supplier invoice details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_member FROM public.supplier_members WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR UPDATE;
 IF NOT FOUND OR NOT (v_member.member_role IN ('owner','manager') OR v_member.can_manage_prices IS TRUE) THEN
  RAISE EXCEPTION 'An authorised supplier finance role is required.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR SHARE;
 IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
  RAISE EXCEPTION 'Supplier account is not eligible to submit invoices.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO v_order FROM public.surprise_procurement_orders WHERE id=p_order_id AND supplier_id=p_supplier_id FOR SHARE;
 IF NOT FOUND OR v_order.procurement_status IN ('draft','cancelled','failed') OR v_order.currency_code<>p_currency_code THEN
  RAISE EXCEPTION 'Invoice must reference an eligible purchase order in the same currency.' USING ERRCODE='55000';
 END IF;
 IF p_total_minor>v_order.total_cost_minor THEN
  RAISE EXCEPTION 'Invoice amount exceeds the purchase-order total.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_existing FROM public.supplier_finance_action_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
 IF FOUND THEN
  IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id OR v_existing.action_type<>'submit_invoice' OR v_existing.payload_hash<>p_payload_hash THEN
   RAISE EXCEPTION 'Invoice idempotency key conflicts with another action.' USING ERRCODE='23505';
  END IF;
  RETURN v_existing.result||jsonb_build_object('replayed',true);
 END IF;
 INSERT INTO public.supplier_procurement_invoices(invoice_reference,supplier_id,procurement_order_id,supplier_invoice_number,
  invoice_date,due_date,currency_code,invoice_total_minor,invoice_note,submitted_by)
 VALUES('RWI-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),p_supplier_id,p_order_id,btrim(p_invoice_number),
  p_invoice_date,p_due_date,p_currency_code,p_total_minor,NULLIF(btrim(p_note),''),p_actor_user_id)
 RETURNING * INTO v_invoice;
 v_result:=jsonb_build_object('invoice_id',v_invoice.id,'invoice_reference',v_invoice.invoice_reference,'status',v_invoice.invoice_status);
 INSERT INTO public.supplier_finance_action_requests VALUES(p_idempotency_key,p_supplier_id,p_actor_user_id,'submit_invoice',p_payload_hash,v_result,now());
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details)
 VALUES(p_supplier_id,p_actor_user_id,v_member.id,'invoice_submitted','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'purchase_order',v_order.procurement_reference,'amount_minor',p_total_minor,'currency',p_currency_code));
 RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.review_supplier_procurement_invoice_atomic(
 p_actor_user_id uuid,p_invoice_id uuid,p_decision text,p_note text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_procurement_invoices%ROWTYPE;
BEGIN
 IF p_actor_user_id IS NULL OR p_invoice_id IS NULL OR p_decision NOT IN ('approve','reject')
 OR (p_decision='reject' AND length(btrim(COALESCE(p_note,'')))<5) OR length(COALESCE(p_note,''))>2000 THEN
  RAISE EXCEPTION 'Invoice review details are invalid.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO v_invoice FROM public.supplier_procurement_invoices WHERE id=p_invoice_id FOR UPDATE;
 IF NOT FOUND OR v_invoice.invoice_status NOT IN ('submitted','under_review') THEN
  RAISE EXCEPTION 'Invoice is not awaiting review.' USING ERRCODE='55000';
 END IF;
 IF p_decision='approve' AND NOT EXISTS(SELECT 1 FROM public.suppliers s WHERE s.id=v_invoice.supplier_id AND s.supplier_status='active' AND s.verification_status='verified' AND s.agreement_status='signed') THEN
  RAISE EXCEPTION 'Supplier is not eligible for invoice approval.' USING ERRCODE='55000';
 END IF;
 UPDATE public.supplier_procurement_invoices SET invoice_status=CASE WHEN p_decision='approve' THEN 'approved' ELSE 'rejected' END,
 reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=NULLIF(btrim(p_note),''),updated_at=clock_timestamp()
 WHERE id=v_invoice.id RETURNING * INTO v_invoice;
 INSERT INTO public.supplier_activity_events(supplier_id,actor_user_id,event_type,target_type,target_id,details)
 VALUES(v_invoice.supplier_id,p_actor_user_id,'invoice_reviewed','procurement_invoice',v_invoice.id,
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'decision',p_decision,'status',v_invoice.invoice_status));
 RETURN jsonb_build_object('invoice_id',v_invoice.id,'status',v_invoice.invoice_status);
END $$;

CREATE OR REPLACE FUNCTION public.record_supplier_procurement_payment_atomic(
 p_actor_user_id uuid,p_supplier_id uuid,p_invoice_id uuid,p_amount_minor bigint,
 p_currency_code text,p_method text,p_external_reference text,p_paid_at timestamptz,
 p_note text,p_idempotency_key uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_invoice public.supplier_procurement_invoices%ROWTYPE; v_payment public.supplier_procurement_payments%ROWTYPE;
 v_existing public.supplier_finance_action_requests%ROWTYPE; v_paid bigint; v_remaining bigint; v_result jsonb;
BEGIN
 IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_invoice_id IS NULL OR p_amount_minor IS NULL OR p_amount_minor<=0
 OR p_currency_code !~ '^[A-Z]{3}$' OR p_method NOT IN ('bank_transfer','cash','other')
 OR p_external_reference IS NULL OR length(btrim(p_external_reference)) NOT BETWEEN 3 AND 120
 OR p_paid_at IS NULL OR p_paid_at>now()+interval '5 minutes' OR p_idempotency_key IS NULL
 OR p_payload_hash !~ '^[a-f0-9]{64}$' OR length(COALESCE(p_note,''))>2000 THEN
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
  jsonb_build_object('invoice_reference',v_invoice.invoice_reference,'payment_reference',v_payment.payment_reference,'amount_minor',p_amount_minor,'currency',p_currency_code,'external_reference',p_external_reference));
 RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.submit_supplier_procurement_invoice_atomic(uuid,uuid,uuid,text,date,date,text,bigint,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_supplier_procurement_invoice_atomic(uuid,uuid,uuid,text,date,date,text,bigint,text,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamptz,text,uuid,text) TO service_role;

COMMIT;
