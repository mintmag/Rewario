-- Stage 9.5.186 — supplier dispatch and shipment registration.
-- Supplier can acknowledge and dispatch only its own approved Rewario purchase orders.
-- Receiving, quality inspection and final fulfilment acceptance remain Rewario-controlled.
BEGIN;

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_event_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_event_type_check
  CHECK (event_type IN (
    'supplier_created','verification_case_opened','verification_submitted','verification_decided',
    'agreement_issued','agreement_signed','agreement_expired','agreement_terminated',
    'supplier_activated','supplier_suspended','supplier_terminated',
    'member_invited','member_joined','member_revoked','offer_submitted','offer_updated','offer_reviewed',
    'product_submitted','product_reviewed','catalogue_imported','catalogue_sync',
    'verification_evidence_uploaded','verification_evidence_reviewed',
    'procurement_order_acknowledged','procurement_order_dispatched'
  ));

CREATE TABLE IF NOT EXISTS public.supplier_procurement_dispatch_requests (
  idempotency_key UUID PRIMARY KEY,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  procurement_order_id UUID NOT NULL REFERENCES public.surprise_procurement_orders(id) ON DELETE RESTRICT,
  shipment_id UUID NOT NULL REFERENCES public.surprise_supplier_shipments(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.supplier_procurement_dispatch_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_procurement_dispatch_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.supplier_procurement_dispatch_requests TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_supplier_procurement_order_atomic(
  p_actor_user_id UUID,
  p_supplier_id UUID,
  p_order_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_carrier_name TEXT,
  p_tracking_reference TEXT,
  p_estimated_arrival_at TIMESTAMPTZ,
  p_notes TEXT DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_member public.supplier_members%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_order public.surprise_procurement_orders%ROWTYPE;
  v_existing public.supplier_procurement_dispatch_requests%ROWTYPE;
  v_shipment public.surprise_supplier_shipments%ROWTYPE;
  v_result JSONB;
  v_shipment_reference TEXT;
  v_item_count INTEGER;
BEGIN
  IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_order_id IS NULL
     OR p_expected_updated_at IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_carrier_name IS NULL OR length(btrim(p_carrier_name)) NOT BETWEEN 2 AND 100
     OR p_tracking_reference IS NULL OR length(btrim(p_tracking_reference)) NOT BETWEEN 3 AND 120
     OR p_estimated_arrival_at IS NULL
     OR p_estimated_arrival_at < now()
     OR p_estimated_arrival_at > now()+interval '180 days'
     OR (p_notes IS NOT NULL AND length(btrim(p_notes))>500)
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100)
  THEN RAISE EXCEPTION 'Invalid supplier dispatch details.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_member FROM public.supplier_members
   WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active'
   FOR UPDATE;
  IF NOT FOUND OR NOT (
    v_member.member_role IN ('owner','manager')
    OR v_member.can_manage_inventory IS TRUE
  ) THEN RAISE EXCEPTION 'An authorised supplier dispatch role is required.' USING ERRCODE='42501'; END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active'
     OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed'
  THEN RAISE EXCEPTION 'Supplier account is not eligible to dispatch.' USING ERRCODE='42501'; END IF;

  SELECT * INTO v_existing FROM public.supplier_procurement_dispatch_requests
   WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.procurement_order_id<>p_order_id
       OR v_existing.actor_user_id<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash
    THEN RAISE EXCEPTION 'Dispatch idempotency key conflicts with another request.' USING ERRCODE='23505'; END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found for this supplier.' USING ERRCODE='P0002'; END IF;
  IF v_order.updated_at IS DISTINCT FROM p_expected_updated_at
  THEN RAISE EXCEPTION 'Purchase order changed. Refresh before dispatch.' USING ERRCODE='40001'; END IF;
  IF v_order.procurement_status NOT IN ('acknowledged','confirmed','partially_shipped')
  THEN RAISE EXCEPTION 'Only an acknowledged purchase order can be dispatched.' USING ERRCODE='55000'; END IF;

  SELECT count(*)::INTEGER INTO v_item_count
   FROM public.surprise_procurement_order_items
   WHERE procurement_order_id=p_order_id
     AND quantity_acknowledged>quantity_shipped
     AND item_status IN ('acknowledged','confirmed','partially_shipped');
  IF v_item_count=0 THEN RAISE EXCEPTION 'There are no acknowledged quantities awaiting dispatch.' USING ERRCODE='55000'; END IF;

  UPDATE public.surprise_procurement_order_items
   SET quantity_shipped=quantity_acknowledged,
       item_status=CASE WHEN quantity_acknowledged=quantity_ordered THEN 'shipped' ELSE 'partially_shipped' END,
       updated_at=now()
   WHERE procurement_order_id=p_order_id
     AND quantity_acknowledged>quantity_shipped
     AND item_status IN ('acknowledged','confirmed','partially_shipped');

  v_shipment_reference := 'RWS-'||upper(substr(replace(gen_random_uuid()::TEXT,'-',''),1,16));
  INSERT INTO public.surprise_supplier_shipments(
    procurement_order_id,shipment_reference,supplier_tracking_reference,carrier_name,
    shipment_status,shipped_at,estimated_arrival_at,notes
  ) VALUES (
    p_order_id,v_shipment_reference,btrim(p_tracking_reference),btrim(p_carrier_name),
    'in_transit',now(),p_estimated_arrival_at,NULLIF(btrim(p_notes),'')
  ) RETURNING * INTO v_shipment;

  UPDATE public.surprise_procurement_orders
   SET procurement_status=CASE WHEN EXISTS (
       SELECT 1 FROM public.surprise_procurement_order_items i
       WHERE i.procurement_order_id=p_order_id AND i.quantity_shipped<i.quantity_ordered
     ) THEN 'partially_shipped' ELSE 'shipped' END,
       shipped_at=COALESCE(shipped_at,now()),updated_at=now()
   WHERE id=p_order_id RETURNING * INTO v_order;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES (
    p_supplier_id,p_actor_user_id,v_member.id,'procurement_order_dispatched',
    'procurement_order',p_order_id,
    jsonb_build_object('procurement_reference',v_order.procurement_reference,
      'shipment_reference',v_shipment.shipment_reference,
      'carrier_name',v_shipment.carrier_name,
      'tracking_reference',v_shipment.supplier_tracking_reference,
      'estimated_arrival_at',v_shipment.estimated_arrival_at,
      'request_id',p_request_id)
  );

  v_result:=jsonb_build_object(
    'order_id',v_order.id,'order_reference',v_order.procurement_reference,
    'order_status',v_order.procurement_status,'shipment_id',v_shipment.id,
    'shipment_reference',v_shipment.shipment_reference,
    'shipment_status',v_shipment.shipment_status,
    'shipped_at',v_shipment.shipped_at,
    'estimated_arrival_at',v_shipment.estimated_arrival_at
  );
  INSERT INTO public.supplier_procurement_dispatch_requests(
    idempotency_key,supplier_id,procurement_order_id,shipment_id,actor_user_id,payload_hash,result
  ) VALUES(p_idempotency_key,p_supplier_id,p_order_id,v_shipment.id,p_actor_user_id,p_payload_hash,v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.dispatch_supplier_procurement_order_atomic(UUID,UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,TEXT,TEXT)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.dispatch_supplier_procurement_order_atomic(UUID,UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TEXT,TIMESTAMPTZ,TEXT,TEXT)
 TO service_role;

COMMIT;
