-- Stage 9.5.189 — supplier commercial change requests.
-- Price and stock updates are proposals; approved values remain unchanged until Rewario review.
BEGIN;

CREATE TABLE IF NOT EXISTS public.supplier_offer_change_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_reference TEXT NOT NULL UNIQUE,
  idempotency_key UUID NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  offer_id UUID NOT NULL REFERENCES public.supplier_product_offers(id) ON DELETE RESTRICT,
  submitted_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  current_snapshot JSONB NOT NULL CHECK (jsonb_typeof(current_snapshot)='object'),
  proposed_changes JSONB NOT NULL CHECK (jsonb_typeof(proposed_changes)='object'),
  request_status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (request_status IN ('submitted','under_review','approved','rejected','withdrawn')),
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((request_status IN ('approved','rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
      OR (request_status NOT IN ('approved','rejected') AND reviewed_by IS NULL AND reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_offer_one_open_change_request_idx
  ON public.supplier_offer_change_requests(offer_id)
  WHERE request_status IN ('submitted','under_review');
CREATE INDEX IF NOT EXISTS supplier_offer_change_supplier_idx
  ON public.supplier_offer_change_requests(supplier_id,created_at DESC);
ALTER TABLE public.supplier_offer_change_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_offer_change_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.supplier_offer_change_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_supplier_offer_change_atomic(
  p_actor_user_id UUID,p_supplier_id UUID,p_offer_id UUID,p_changes JSONB,
  p_idempotency_key UUID,p_payload_hash TEXT,p_request_id TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_member public.supplier_members%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_offer public.supplier_product_offers%ROWTYPE;
  v_existing public.supplier_offer_change_requests%ROWTYPE;
  v_request public.supplier_offer_change_requests%ROWTYPE;
  v_owner_manager BOOLEAN;
  v_has_price BOOLEAN;
  v_has_inventory BOOLEAN;
  v_currency TEXT;
BEGIN
  IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_offer_id IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_changes IS NULL OR jsonb_typeof(p_changes)<>'object' OR octet_length(p_changes::TEXT)>4000
     OR p_changes='{}'::jsonb
     OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_changes) AS k(key)
       WHERE key NOT IN ('supplier_price_minor','stock_status','available_quantity','lead_time_days','valid_until'))
     OR (p_changes ? 'supplier_price_minor' AND (
       (p_changes->>'supplier_price_minor') IS NULL OR (p_changes->>'supplier_price_minor') !~ '^[1-9][0-9]{0,12}$'))
     OR (p_changes ? 'stock_status' AND (
       (p_changes->>'stock_status') IS NULL OR p_changes->>'stock_status' NOT IN ('in_stock','low_stock','out_of_stock','preorder','made_to_order','unknown')))
     OR (p_changes ? 'available_quantity' AND p_changes->>'available_quantity' IS NOT NULL
       AND p_changes->>'available_quantity' !~ '^(0|[1-9][0-9]{0,12})$')
     OR (p_changes ? 'lead_time_days' AND p_changes->>'lead_time_days' IS NOT NULL
       AND p_changes->>'lead_time_days' !~ '^(0|[1-9][0-9]{0,3})$')
     OR (p_changes ? 'valid_until' AND p_changes->>'valid_until' IS NOT NULL
       AND (p_changes->>'valid_until')::TIMESTAMPTZ<=clock_timestamp())
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Supplier offer update request is invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_member FROM public.supplier_members
  WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active supplier membership is required.' USING ERRCODE='42501'; END IF;
  v_owner_manager:=v_member.member_role IN ('owner','manager');
  v_has_price:=p_changes ? 'supplier_price_minor';
  v_has_inventory:=p_changes ? 'stock_status' OR p_changes ? 'available_quantity' OR p_changes ? 'lead_time_days' OR p_changes ? 'valid_until';
  IF (v_has_price AND NOT v_owner_manager AND NOT v_member.can_manage_prices)
     OR (v_has_inventory AND NOT v_owner_manager AND NOT v_member.can_manage_inventory) THEN
    RAISE EXCEPTION 'Your supplier role does not include the requested commercial update permissions.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'Only active, verified suppliers with a signed agreement may request offer updates.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_offer FROM public.supplier_product_offers
  WHERE id=p_offer_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_offer.offer_status NOT IN ('submitted','under_review','approved') THEN
    RAISE EXCEPTION 'This supplier offer cannot be updated.' USING ERRCODE='55000';
  END IF;
  IF p_changes ? 'supplier_price_minor' AND (p_changes->>'supplier_price_minor')::BIGINT>9000000000000 THEN
    RAISE EXCEPTION 'The proposed supplier price is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'available_quantity' AND p_changes->>'available_quantity' IS NOT NULL
     AND (p_changes->>'available_quantity')::BIGINT>9000000000000 THEN
    RAISE EXCEPTION 'The proposed stock quantity is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'lead_time_days' AND p_changes->>'lead_time_days' IS NOT NULL
     AND (p_changes->>'lead_time_days')::INTEGER>3650 THEN
    RAISE EXCEPTION 'The proposed lead time is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'supplier_price_minor' AND (p_changes->>'supplier_price_minor')::BIGINT<=0 THEN
    RAISE EXCEPTION 'The proposed supplier price must be positive.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'stock_status' AND p_changes->>'stock_status'='out_of_stock'
     AND p_changes ? 'available_quantity' AND COALESCE((p_changes->>'available_quantity')::BIGINT,0)>0 THEN
    RAISE EXCEPTION 'An out-of-stock update cannot include positive available quantity.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_existing FROM public.supplier_offer_change_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.offer_id<>p_offer_id
       OR v_existing.submitted_by<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Supplier offer update idempotency key conflicts with another request.' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('request_id',v_existing.id,'request_reference',v_existing.request_reference,'status',v_existing.request_status,'replayed',TRUE);
  END IF;

  IF EXISTS(SELECT 1 FROM public.supplier_offer_change_requests
    WHERE offer_id=p_offer_id AND request_status IN ('submitted','under_review')) THEN
    RAISE EXCEPTION 'An offer update is already awaiting Rewario review.' USING ERRCODE='23505';
  END IF;

  INSERT INTO public.supplier_offer_change_requests(
    request_reference,idempotency_key,payload_hash,supplier_id,offer_id,submitted_by,current_snapshot,proposed_changes
  ) VALUES(
    'SC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),p_idempotency_key,p_payload_hash,
    p_supplier_id,p_offer_id,p_actor_user_id,
    jsonb_build_object('supplier_price_minor',v_offer.supplier_price_minor,'currency_code',v_offer.currency_code,
      'stock_status',v_offer.stock_status,'available_quantity',v_offer.available_quantity,
      'lead_time_days',v_offer.lead_time_days,'valid_until',v_offer.valid_until),
    p_changes
  ) RETURNING * INTO v_request;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES(
    p_supplier_id,p_actor_user_id,v_member.id,'offer_updated','offer',p_offer_id,
    jsonb_build_object('change_request_id',v_request.id,'request_reference',v_request.request_reference,
      'requested_fields',(SELECT jsonb_agg(key) FROM jsonb_object_keys(p_changes) AS fields(key)),'request_id',p_request_id)
  );

  RETURN jsonb_build_object('request_id',v_request.id,'request_reference',v_request.request_reference,'status',v_request.request_status,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_supplier_offer_change_atomic(UUID,UUID,UUID,JSONB,UUID,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_supplier_offer_change_atomic(UUID,UUID,UUID,JSONB,UUID,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_offer_change_atomic(
  p_actor_user_id UUID,p_request_id UUID,p_decision TEXT,p_review_note TEXT DEFAULT NULL,p_request_id_text TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_request public.supplier_offer_change_requests%ROWTYPE;
  v_offer public.supplier_product_offers%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_note TEXT:=NULLIF(btrim(p_review_note),'');
  v_new_price BIGINT;
BEGIN
  IF p_actor_user_id IS NULL OR p_request_id IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','reject')
     OR (p_decision='reject' AND (v_note IS NULL OR length(v_note)<5))
     OR (v_note IS NOT NULL AND length(v_note)>2000)
     OR (p_request_id_text IS NOT NULL AND length(p_request_id_text)>100) THEN
    RAISE EXCEPTION 'Supplier offer review details are invalid.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_request FROM public.supplier_offer_change_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR v_request.request_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'This supplier offer update is no longer awaiting review.' USING ERRCODE='55000';
  END IF;
  SELECT * INTO v_offer FROM public.supplier_product_offers WHERE id=v_request.offer_id AND supplier_id=v_request.supplier_id FOR UPDATE;
  IF NOT FOUND OR v_offer.offer_status NOT IN ('submitted','under_review','approved') THEN
    RAISE EXCEPTION 'The supplier offer is no longer eligible for an update.' USING ERRCODE='55000';
  END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_request.supplier_id FOR SHARE;
  IF p_decision='approve' AND (v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed') THEN
    RAISE EXCEPTION 'Only an active, verified supplier with a signed agreement can receive approved offer changes.' USING ERRCODE='55000';
  END IF;
  IF COALESCE(v_request.proposed_changes->>'stock_status',v_offer.stock_status)='out_of_stock'
     AND COALESCE(NULLIF(v_request.proposed_changes->>'available_quantity','')::BIGINT,v_offer.available_quantity,0)>0 THEN
    RAISE EXCEPTION 'The requested out-of-stock state conflicts with the offer quantity.' USING ERRCODE='22023';
  END IF;
  IF v_offer.recommended_retail_price_minor IS NOT NULL
     AND v_request.proposed_changes ? 'supplier_price_minor'
     AND (v_request.proposed_changes->>'supplier_price_minor')::BIGINT>v_offer.recommended_retail_price_minor THEN
    RAISE EXCEPTION 'The proposed supplier price exceeds the recorded recommended retail price.' USING ERRCODE='22023';
  END IF;

  IF p_decision='approve' THEN
    IF v_request.proposed_changes ? 'supplier_price_minor' THEN
      v_new_price:=(v_request.proposed_changes->>'supplier_price_minor')::BIGINT;
      INSERT INTO public.supplier_product_price_history(
        offer_id,previous_price_minor,new_price_minor,currency_code,change_reason,changed_by
      ) VALUES(v_offer.id,v_offer.supplier_price_minor,v_new_price,v_offer.currency_code,
        'Rewario approved supplier price update request '||v_request.request_reference,p_actor_user_id);
    END IF;
    UPDATE public.supplier_product_offers SET
      supplier_price_minor=CASE WHEN v_request.proposed_changes ? 'supplier_price_minor' THEN (v_request.proposed_changes->>'supplier_price_minor')::BIGINT ELSE supplier_price_minor END,
      stock_status=CASE WHEN v_request.proposed_changes ? 'stock_status' THEN v_request.proposed_changes->>'stock_status' ELSE stock_status END,
      available_quantity=CASE WHEN v_request.proposed_changes ? 'available_quantity' THEN NULLIF(v_request.proposed_changes->>'available_quantity','')::BIGINT ELSE available_quantity END,
      lead_time_days=CASE WHEN v_request.proposed_changes ? 'lead_time_days' THEN NULLIF(v_request.proposed_changes->>'lead_time_days','')::INTEGER ELSE lead_time_days END,
      valid_until=CASE WHEN v_request.proposed_changes ? 'valid_until' THEN NULLIF(v_request.proposed_changes->>'valid_until','')::TIMESTAMPTZ ELSE valid_until END,
      last_stock_update_at=CASE WHEN v_request.proposed_changes ? 'stock_status' OR v_request.proposed_changes ? 'available_quantity' THEN clock_timestamp() ELSE last_stock_update_at END
    WHERE id=v_offer.id RETURNING * INTO v_offer;
    UPDATE public.supplier_offer_change_requests SET request_status='approved',reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=v_note,updated_at=clock_timestamp()
    WHERE id=v_request.id RETURNING * INTO v_request;
  ELSE
    UPDATE public.supplier_offer_change_requests SET request_status='rejected',reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=v_note,updated_at=clock_timestamp()
    WHERE id=v_request.id RETURNING * INTO v_request;
  END IF;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES(
    v_request.supplier_id,p_actor_user_id,'offer_reviewed','offer',v_offer.id,
    jsonb_build_object('change_request_id',v_request.id,'request_reference',v_request.request_reference,
      'decision',p_decision,'request_status',v_request.request_status,'request_id',p_request_id_text)
  );
  RETURN jsonb_build_object('request_id',v_request.id,'offer_id',v_offer.id,'status',v_request.request_status);
END;
$function$;

REVOKE ALL ON FUNCTION public.review_supplier_offer_change_atomic(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_offer_change_atomic(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;


CREATE OR REPLACE FUNCTION public.review_supplier_product_offer_atomic(
  p_actor_user_id UUID,p_offer_id UUID,p_decision TEXT,p_review_note TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_offer public.supplier_product_offers%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_note TEXT:=NULLIF(btrim(p_review_note),'');
BEGIN
  IF p_actor_user_id IS NULL OR p_offer_id IS NULL OR p_decision IS NULL
     OR p_decision NOT IN ('approve','reject')
     OR (p_decision='reject' AND (v_note IS NULL OR length(v_note)<5))
     OR (v_note IS NOT NULL AND length(v_note)>2000) THEN
    RAISE EXCEPTION 'Supplier product offer review details are invalid.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_offer FROM public.supplier_product_offers WHERE id=p_offer_id FOR UPDATE;
  IF NOT FOUND OR v_offer.offer_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'This supplier offer is no longer awaiting review.' USING ERRCODE='55000';
  END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_offer.supplier_id FOR SHARE;
  SELECT * INTO v_product FROM public.marketplace_products WHERE id=v_offer.product_id FOR SHARE;
  IF p_decision='approve' THEN
    IF v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified'
       OR v_supplier.agreement_status<>'signed' OR v_product.product_status<>'published'
       OR NOT v_product.is_marketplace_eligible THEN
      RAISE EXCEPTION 'Only eligible suppliers and published Marketplace products can have approved offers.' USING ERRCODE='55000';
    END IF;
    UPDATE public.supplier_product_offers SET offer_status='approved',approved_by=p_actor_user_id,
      approved_at=clock_timestamp(),rejection_reason=NULL WHERE id=v_offer.id RETURNING * INTO v_offer;
  ELSE
    UPDATE public.supplier_product_offers SET offer_status='rejected',approved_by=NULL,
      approved_at=NULL,rejection_reason=v_note WHERE id=v_offer.id RETURNING * INTO v_offer;
  END IF;
  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES(
    v_offer.supplier_id,p_actor_user_id,'offer_reviewed','offer',v_offer.id,
    jsonb_build_object('decision',p_decision,'offer_status',v_offer.offer_status,'review_note',v_note)
  );
  RETURN jsonb_build_object('offer_id',v_offer.id,'offer_reference',v_offer.offer_reference,'status',v_offer.offer_status);
END;
$function$;

REVOKE ALL ON FUNCTION public.review_supplier_product_offer_atomic(UUID,UUID,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_product_offer_atomic(UUID,UUID,TEXT,TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_product_submission_atomic(
  p_actor_user_id UUID,p_submission_id UUID,p_decision TEXT,p_category_id UUID DEFAULT NULL,
  p_review_note TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_submission public.supplier_product_submissions%ROWTYPE;
  v_category public.marketplace_categories%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_note TEXT:=NULLIF(btrim(p_review_note),'');
  v_category_id UUID;
  v_slug TEXT;
BEGIN
  IF p_actor_user_id IS NULL OR p_submission_id IS NULL OR p_decision IS NULL
     OR p_decision NOT IN ('approve','reject')
     OR (p_decision='reject' AND (v_note IS NULL OR length(v_note)<5))
     OR (v_note IS NOT NULL AND length(v_note)>2000) THEN
    RAISE EXCEPTION 'Supplier product proposal review details are invalid.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_submission FROM public.supplier_product_submissions WHERE id=p_submission_id FOR UPDATE;
  IF NOT FOUND OR v_submission.submission_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'This supplier product proposal is no longer awaiting review.' USING ERRCODE='55000';
  END IF;
  IF p_decision='approve' THEN
    SELECT * INTO v_supplier FROM public.suppliers WHERE id=v_submission.supplier_id FOR SHARE;
    IF v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
      RAISE EXCEPTION 'Only an active, verified supplier with a signed agreement can have a product proposal approved.' USING ERRCODE='55000';
    END IF;
    v_category_id:=COALESCE(p_category_id,v_submission.proposed_category_id);
    IF v_category_id IS NULL THEN RAISE EXCEPTION 'Choose a Rewario category before approving this product proposal.' USING ERRCODE='22023'; END IF;
    SELECT * INTO v_category FROM public.marketplace_categories WHERE id=v_category_id AND is_active=TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'The selected Marketplace category is not active.' USING ERRCODE='22023'; END IF;
    v_slug:=trim(both '-' from regexp_replace(lower(v_submission.proposed_product_name),'[^a-z0-9]+','-','g'));
    IF v_slug='' THEN v_slug:='product'; END IF;
    v_slug:=left(v_slug,120)||'-'||lower(substr(replace(gen_random_uuid()::text,'-',''),1,10));
    INSERT INTO public.marketplace_products(
      product_reference,category_id,product_name,product_slug,brand_name,short_description,full_description,
      product_type,product_status,is_gift_eligible,is_marketplace_eligible,requires_procurement,requires_delivery,
      specifications,created_by
    ) VALUES(
      'RWP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),v_category_id,
      v_submission.proposed_product_name,v_slug,v_submission.proposed_brand_name,
      left(COALESCE(v_submission.proposed_description,''),250),v_submission.proposed_description,
      v_submission.proposed_product_type,'under_review',TRUE,TRUE,
      v_submission.proposed_product_type='physical',v_submission.proposed_product_type='physical',
      v_submission.proposed_specifications,p_actor_user_id
    ) RETURNING * INTO v_product;
    UPDATE public.supplier_product_submissions SET submission_status='approved',
      resulting_product_id=v_product.id,reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),
      review_notes=v_note,rejection_reason=NULL WHERE id=v_submission.id RETURNING * INTO v_submission;
  ELSE
    UPDATE public.supplier_product_submissions SET submission_status='rejected',
      reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_notes=v_note,
      rejection_reason=v_note WHERE id=v_submission.id RETURNING * INTO v_submission;
  END IF;
  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES(
    v_submission.supplier_id,p_actor_user_id,'product_reviewed','product',v_submission.id,
    jsonb_build_object('submission_reference',v_submission.submission_reference,
      'decision',p_decision,'submission_status',v_submission.submission_status,
      'resulting_product_id',v_submission.resulting_product_id)
  );
  RETURN jsonb_build_object('submission_id',v_submission.id,'submission_reference',v_submission.submission_reference,
    'status',v_submission.submission_status,'product_id',v_submission.resulting_product_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.review_supplier_product_submission_atomic(UUID,UUID,TEXT,UUID,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_product_submission_atomic(UUID,UUID,TEXT,UUID,TEXT) TO service_role;

COMMIT;
))
     OR (p_changes ? 'stock_status' AND p_changes->>'stock_status' NOT IN ('in_stock','low_stock','out_of_stock','preorder','made_to_order','unknown'))
     OR (p_changes ? 'available_quantity' AND p_changes->>'available_quantity' IS NOT NULL
       AND p_changes->>'available_quantity' !~ '^(0|[1-9][0-9]{0,12})$')
     OR (p_changes ? 'lead_time_days' AND p_changes->>'lead_time_days' IS NOT NULL
       AND p_changes->>'lead_time_days' !~ '^(0|[1-9][0-9]{0,3})$')
     OR (p_changes ? 'valid_until' AND p_changes->>'valid_until' IS NOT NULL
       AND (p_changes->>'valid_until')::TIMESTAMPTZ<=clock_timestamp())
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Supplier offer update request is invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_member FROM public.supplier_members
  WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active supplier membership is required.' USING ERRCODE='42501'; END IF;
  v_owner_manager:=v_member.member_role IN ('owner','manager');
  v_has_price:=p_changes ? 'supplier_price_minor';
  v_has_inventory:=p_changes ? 'stock_status' OR p_changes ? 'available_quantity' OR p_changes ? 'lead_time_days' OR p_changes ? 'valid_until';
  IF (v_has_price AND NOT v_owner_manager AND NOT v_member.can_manage_prices)
     OR (v_has_inventory AND NOT v_owner_manager AND NOT v_member.can_manage_inventory) THEN
    RAISE EXCEPTION 'Your supplier role does not include the requested commercial update permissions.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'Only active, verified suppliers with a signed agreement may request offer updates.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_offer FROM public.supplier_product_offers
  WHERE id=p_offer_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_offer.offer_status NOT IN ('submitted','under_review','approved') THEN
    RAISE EXCEPTION 'This supplier offer cannot be updated.' USING ERRCODE='55000';
  END IF;
  IF p_changes ? 'supplier_price_minor' AND (p_changes->>'supplier_price_minor')::BIGINT>9000000000000 THEN
    RAISE EXCEPTION 'The proposed supplier price is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'available_quantity' AND p_changes->>'available_quantity' IS NOT NULL
     AND (p_changes->>'available_quantity')::BIGINT>9000000000000 THEN
    RAISE EXCEPTION 'The proposed stock quantity is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'lead_time_days' AND p_changes->>'lead_time_days' IS NOT NULL
     AND (p_changes->>'lead_time_days')::INTEGER>3650 THEN
    RAISE EXCEPTION 'The proposed lead time is too large.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'supplier_price_minor' AND (p_changes->>'supplier_price_minor')::BIGINT<=0 THEN
    RAISE EXCEPTION 'The proposed supplier price must be positive.' USING ERRCODE='22023';
  END IF;
  IF p_changes ? 'stock_status' AND p_changes->>'stock_status'='out_of_stock'
     AND p_changes ? 'available_quantity' AND COALESCE((p_changes->>'available_quantity')::BIGINT,0)>0 THEN
    RAISE EXCEPTION 'An out-of-stock update cannot include positive available quantity.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_existing FROM public.supplier_offer_change_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.offer_id<>p_offer_id
       OR v_existing.submitted_by<>p_actor_user_id OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Supplier offer update idempotency key conflicts with another request.' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object('request_id',v_existing.id,'request_reference',v_existing.request_reference,'status',v_existing.request_status,'replayed',TRUE);
  END IF;

  IF EXISTS(SELECT 1 FROM public.supplier_offer_change_requests
    WHERE offer_id=p_offer_id AND request_status IN ('submitted','under_review')) THEN
    RAISE EXCEPTION 'An offer update is already awaiting Rewario review.' USING ERRCODE='23505';
  END IF;

  INSERT INTO public.supplier_offer_change_requests(
    request_reference,idempotency_key,payload_hash,supplier_id,offer_id,submitted_by,current_snapshot,proposed_changes
  ) VALUES(
    'SC-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),p_idempotency_key,p_payload_hash,
    p_supplier_id,p_offer_id,p_actor_user_id,
    jsonb_build_object('supplier_price_minor',v_offer.supplier_price_minor,'currency_code',v_offer.currency_code,
      'stock_status',v_offer.stock_status,'available_quantity',v_offer.available_quantity,
      'lead_time_days',v_offer.lead_time_days,'valid_until',v_offer.valid_until),
    p_changes
  ) RETURNING * INTO v_request;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES(
    p_supplier_id,p_actor_user_id,v_member.id,'offer_updated','offer',p_offer_id,
    jsonb_build_object('change_request_id',v_request.id,'request_reference',v_request.request_reference,
      'requested_fields',jsonb_object_keys(p_changes),'request_id',p_request_id)
  );

  RETURN jsonb_build_object('request_id',v_request.id,'request_reference',v_request.request_reference,'status',v_request.request_status,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_supplier_offer_change_atomic(UUID,UUID,UUID,JSONB,UUID,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_supplier_offer_change_atomic(UUID,UUID,UUID,JSONB,UUID,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.review_supplier_offer_change_atomic(
  p_actor_user_id UUID,p_request_id UUID,p_decision TEXT,p_review_note TEXT DEFAULT NULL,p_request_id_text TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_request public.supplier_offer_change_requests%ROWTYPE;
  v_offer public.supplier_product_offers%ROWTYPE;
  v_note TEXT:=NULLIF(btrim(p_review_note),'');
  v_new_price BIGINT;
BEGIN
  IF p_actor_user_id IS NULL OR p_request_id IS NULL OR p_decision NOT IN ('approve','reject')
     OR (p_decision='reject' AND (v_note IS NULL OR length(v_note)<5))
     OR (v_note IS NOT NULL AND length(v_note)>2000)
     OR (p_request_id_text IS NOT NULL AND length(p_request_id_text)>100) THEN
    RAISE EXCEPTION 'Supplier offer review details are invalid.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_request FROM public.supplier_offer_change_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR v_request.request_status NOT IN ('submitted','under_review') THEN
    RAISE EXCEPTION 'This supplier offer update is no longer awaiting review.' USING ERRCODE='55000';
  END IF;
  SELECT * INTO v_offer FROM public.supplier_product_offers WHERE id=v_request.offer_id AND supplier_id=v_request.supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The supplier offer could not be found.' USING ERRCODE='P0002'; END IF;

  IF p_decision='approve' THEN
    IF v_request.proposed_changes ? 'supplier_price_minor' THEN
      v_new_price:=(v_request.proposed_changes->>'supplier_price_minor')::BIGINT;
      INSERT INTO public.supplier_product_price_history(
        offer_id,previous_price_minor,new_price_minor,currency_code,change_reason,changed_by
      ) VALUES(v_offer.id,v_offer.supplier_price_minor,v_new_price,v_offer.currency_code,
        'Rewario approved supplier price update request '||v_request.request_reference,p_actor_user_id);
    END IF;
    UPDATE public.supplier_product_offers SET
      supplier_price_minor=CASE WHEN v_request.proposed_changes ? 'supplier_price_minor' THEN (v_request.proposed_changes->>'supplier_price_minor')::BIGINT ELSE supplier_price_minor END,
      stock_status=CASE WHEN v_request.proposed_changes ? 'stock_status' THEN v_request.proposed_changes->>'stock_status' ELSE stock_status END,
      available_quantity=CASE WHEN v_request.proposed_changes ? 'available_quantity' THEN NULLIF(v_request.proposed_changes->>'available_quantity','')::BIGINT ELSE available_quantity END,
      lead_time_days=CASE WHEN v_request.proposed_changes ? 'lead_time_days' THEN NULLIF(v_request.proposed_changes->>'lead_time_days','')::INTEGER ELSE lead_time_days END,
      valid_until=CASE WHEN v_request.proposed_changes ? 'valid_until' THEN NULLIF(v_request.proposed_changes->>'valid_until','')::TIMESTAMPTZ ELSE valid_until END,
      last_stock_update_at=CASE WHEN v_request.proposed_changes ? 'stock_status' OR v_request.proposed_changes ? 'available_quantity' THEN clock_timestamp() ELSE last_stock_update_at END
    WHERE id=v_offer.id RETURNING * INTO v_offer;
    UPDATE public.supplier_offer_change_requests SET request_status='approved',reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=v_note
    WHERE id=v_request.id RETURNING * INTO v_request;
  ELSE
    UPDATE public.supplier_offer_change_requests SET request_status='rejected',reviewed_by=p_actor_user_id,reviewed_at=clock_timestamp(),review_note=v_note
    WHERE id=v_request.id RETURNING * INTO v_request;
  END IF;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,event_type,target_type,target_id,details
  ) VALUES(
    v_request.supplier_id,p_actor_user_id,'offer_reviewed','offer',v_offer.id,
    jsonb_build_object('change_request_id',v_request.id,'request_reference',v_request.request_reference,
      'decision',p_decision,'request_status',v_request.request_status,'request_id',p_request_id_text)
  );
  RETURN jsonb_build_object('request_id',v_request.id,'offer_id',v_offer.id,'status',v_request.request_status);
END;
$function$;

REVOKE ALL ON FUNCTION public.review_supplier_offer_change_atomic(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_supplier_offer_change_atomic(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
