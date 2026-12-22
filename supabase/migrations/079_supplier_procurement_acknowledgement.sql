-- Stage 9.5.185 — Audited supplier purchase-order acknowledgement.
-- Supplier actions are tenant-checked, idempotent and atomic. Receipt remains Rewario-controlled.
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
    'procurement_order_acknowledged'
  ));

ALTER TABLE public.supplier_activity_events
  DROP CONSTRAINT IF EXISTS supplier_activity_events_target_type_check;
ALTER TABLE public.supplier_activity_events
  ADD CONSTRAINT supplier_activity_events_target_type_check
  CHECK (target_type IN ('supplier','verification_case','agreement','member','offer','product','import_batch','sync_event','verification_evidence','procurement_order'));

CREATE TABLE IF NOT EXISTS public.supplier_procurement_action_requests (
  idempotency_key UUID PRIMARY KEY,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  procurement_order_id UUID NOT NULL REFERENCES public.surprise_procurement_orders(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (action_type='acknowledge'),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.supplier_procurement_action_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_procurement_action_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.supplier_procurement_action_requests TO service_role;

CREATE OR REPLACE FUNCTION public.acknowledge_supplier_procurement_order_atomic(
  p_actor_user_id UUID,
  p_supplier_id UUID,
  p_order_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_supplier_reference TEXT DEFAULT NULL,
  p_expected_delivery_at TIMESTAMPTZ DEFAULT NULL,
  p_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
  v_member public.supplier_members%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_order public.surprise_procurement_orders%ROWTYPE;
  v_existing public.supplier_procurement_action_requests%ROWTYPE;
  v_result JSONB;
  v_reference TEXT;
BEGIN
  IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_order_id IS NULL
     OR p_expected_updated_at IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR (p_supplier_reference IS NOT NULL AND length(btrim(p_supplier_reference)) NOT BETWEEN 1 AND 100)
     OR (p_expected_delivery_at IS NOT NULL AND p_expected_delivery_at < now()-interval '1 day')
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Invalid purchase-order acknowledgement.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_member FROM public.supplier_members
   WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active'
   FOR UPDATE;
  IF NOT FOUND OR v_member.member_role NOT IN ('owner','manager') THEN
    RAISE EXCEPTION 'An active supplier owner or manager is required.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active'
     OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'This supplier account is not eligible to acknowledge purchase orders.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_existing FROM public.supplier_procurement_action_requests
   WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.procurement_order_id<>p_order_id
       OR v_existing.actor_user_id<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Idempotency key conflicts with another supplier action.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',true);
  END IF;

  SELECT * INTO v_order FROM public.surprise_procurement_orders
   WHERE id=p_order_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found for this supplier.' USING ERRCODE='P0002'; END IF;
  IF v_order.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This purchase order has changed. Refresh it before acknowledging.' USING ERRCODE='40001';
  END IF;
  IF v_order.procurement_status NOT IN ('submitted','acknowledged') THEN
    RAISE EXCEPTION 'Only submitted purchase orders can be acknowledged.' USING ERRCODE='55000';
  END IF;

  UPDATE public.surprise_procurement_order_items
   SET quantity_acknowledged=quantity_ordered,
       item_status='acknowledged',
       updated_at=now()
   WHERE procurement_order_id=p_order_id
     AND item_status='pending';
  IF NOT FOUND AND NOT EXISTS (
    SELECT 1 FROM public.surprise_procurement_order_items
     WHERE procurement_order_id=p_order_id AND item_status='acknowledged'
  ) THEN
    RAISE EXCEPTION 'This purchase order has no acknowledgeable items.' USING ERRCODE='55000';
  END IF;

  v_reference := COALESCE(NULLIF(btrim(p_supplier_reference),''),v_order.supplier_reference);
  UPDATE public.surprise_procurement_orders
   SET procurement_status='acknowledged',
       supplier_reference=v_reference,
       expected_delivery_at=COALESCE(p_expected_delivery_at,expected_delivery_at),
       acknowledged_at=COALESCE(acknowledged_at,now()),
       updated_at=now()
   WHERE id=p_order_id
   RETURNING * INTO v_order;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES (
    p_supplier_id,p_actor_user_id,v_member.id,'procurement_order_acknowledged',
    'procurement_order',p_order_id,
    jsonb_build_object('procurement_reference',v_order.procurement_reference,
      'supplier_reference',v_order.supplier_reference,
      'expected_delivery_at',v_order.expected_delivery_at,
      'request_id',p_request_id)
  );

  v_result:=jsonb_build_object(
    'order_id',v_order.id,'reference',v_order.procurement_reference,
    'status',v_order.procurement_status,'acknowledged_at',v_order.acknowledged_at,
    'supplier_reference',v_order.supplier_reference,
    'expected_delivery_at',v_order.expected_delivery_at,'replayed',false
  );
  INSERT INTO public.supplier_procurement_action_requests(
    idempotency_key,supplier_id,procurement_order_id,actor_user_id,action_type,payload_hash,result
  ) VALUES(p_idempotency_key,p_supplier_id,p_order_id,p_actor_user_id,'acknowledge',p_payload_hash,v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.acknowledge_supplier_procurement_order_atomic(UUID,UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TIMESTAMPTZ,TEXT)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.acknowledge_supplier_procurement_order_atomic(UUID,UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TIMESTAMPTZ,TEXT)
 TO service_role;

COMMENT ON FUNCTION public.acknowledge_supplier_procurement_order_atomic(UUID,UUID,UUID,TIMESTAMPTZ,UUID,TEXT,TEXT,TIMESTAMPTZ,TEXT)
 IS 'Allows an active supplier owner or manager to acknowledge only that supplier own submitted purchase order. It is idempotent and records an immutable supplier activity event. Goods receipt remains a separate Rewario-controlled operation.';

COMMIT;
