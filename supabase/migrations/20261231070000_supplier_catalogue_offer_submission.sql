-- Stage 9.5.188 — supplier catalogue offers and new-product proposals.
-- Suppliers may submit commercial offers; Rewario retains canonical catalogue approval.
BEGIN;

CREATE TABLE IF NOT EXISTS public.supplier_catalogue_requests (
  idempotency_key UUID PRIMARY KEY,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (action_type IN ('offer_existing','propose_new')),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  target_id UUID,
  result JSONB NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.supplier_catalogue_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.supplier_catalogue_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.supplier_catalogue_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_supplier_catalogue_offer_atomic(
  p_actor_user_id UUID,
  p_supplier_id UUID,
  p_product_id UUID,
  p_variant_id UUID,
  p_supplier_sku TEXT,
  p_supplier_product_name TEXT,
  p_supplier_description TEXT,
  p_currency_code TEXT,
  p_supplier_price_minor BIGINT,
  p_recommended_retail_price_minor BIGINT,
  p_minimum_order_quantity INTEGER,
  p_available_quantity BIGINT,
  p_stock_status TEXT,
  p_lead_time_days INTEGER,
  p_valid_until TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_request_id TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_member public.supplier_members%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_variant public.marketplace_product_variants%ROWTYPE;
  v_existing public.supplier_catalogue_requests%ROWTYPE;
  v_offer public.supplier_product_offers%ROWTYPE;
  v_sku TEXT;
  v_name TEXT;
  v_description TEXT;
  v_currency TEXT;
BEGIN
  v_sku:=NULLIF(btrim(p_supplier_sku),'');
  v_name:=NULLIF(btrim(p_supplier_product_name),'');
  v_description:=NULLIF(btrim(p_supplier_description),'');
  v_currency:=upper(btrim(COALESCE(p_currency_code,'')));
  IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_product_id IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_supplier_price_minor IS NULL OR p_supplier_price_minor<=0
     OR p_recommended_retail_price_minor IS NOT NULL AND p_recommended_retail_price_minor<p_supplier_price_minor
     OR p_minimum_order_quantity IS NULL OR p_minimum_order_quantity NOT BETWEEN 1 AND 1000000
     OR p_available_quantity IS NOT NULL AND p_available_quantity<0
     OR p_stock_status IS NULL OR p_stock_status NOT IN ('in_stock','low_stock','out_of_stock','preorder','made_to_order','unknown')
     OR p_lead_time_days IS NOT NULL AND p_lead_time_days NOT BETWEEN 0 AND 3650
     OR p_valid_until IS NOT NULL AND p_valid_until<=clock_timestamp()
     OR (v_sku IS NOT NULL AND length(v_sku)>100)
     OR (v_name IS NOT NULL AND length(v_name)>250)
     OR (v_description IS NOT NULL AND length(v_description)>4000)
     OR v_currency !~ '^[A-Z]{3}$'
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'Supplier product offer details are invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_member FROM public.supplier_members
  WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR (v_member.member_role NOT IN ('owner','manager') AND NOT v_member.can_manage_products) THEN
    RAISE EXCEPTION 'Supplier product-management permission is required.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'Only active, verified suppliers with a signed agreement may submit offers.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_product FROM public.marketplace_products WHERE id=p_product_id FOR SHARE;
  IF NOT FOUND OR v_product.product_status<>'published' OR NOT v_product.is_marketplace_eligible THEN
    RAISE EXCEPTION 'Choose a published Rewario Marketplace product.' USING ERRCODE='22023';
  END IF;
  IF p_variant_id IS NOT NULL THEN
    SELECT * INTO v_variant FROM public.marketplace_product_variants
    WHERE id=p_variant_id AND product_id=p_product_id AND is_active=TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'The selected product variant is unavailable.' USING ERRCODE='22023'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.currencies WHERE currency_code=v_currency AND is_active=TRUE) THEN
    RAISE EXCEPTION 'Choose an active offer currency.' USING ERRCODE='22023';
  END IF;
  IF p_stock_status='out_of_stock' AND COALESCE(p_available_quantity,0)>0 THEN
    RAISE EXCEPTION 'An out-of-stock offer cannot have a positive available quantity.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.supplier_product_offers
    WHERE supplier_id=p_supplier_id AND product_id=p_product_id
      AND variant_id IS NOT DISTINCT FROM p_variant_id
      AND offer_status IN ('submitted','under_review','approved')
  ) THEN
    RAISE EXCEPTION 'An active offer for this product and variant already exists in this supplier account.' USING ERRCODE='23505';
  END IF;

  SELECT * INTO v_existing FROM public.supplier_catalogue_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
       OR v_existing.action_type<>'offer_existing' OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Supplier offer idempotency key conflicts with another request.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',TRUE);
  END IF;

  INSERT INTO public.supplier_product_offers(
    offer_reference,supplier_id,product_id,variant_id,supplier_sku,supplier_product_name,
    supplier_description,currency_code,supplier_price_minor,recommended_retail_price_minor,
    minimum_order_quantity,available_quantity,stock_status,lead_time_days,offer_status,valid_from,valid_until
  ) VALUES (
    'SO-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),p_supplier_id,p_product_id,p_variant_id,
    v_sku,v_name,v_description,v_currency,p_supplier_price_minor,p_recommended_retail_price_minor,
    p_minimum_order_quantity,p_available_quantity,p_stock_status,p_lead_time_days,'submitted',clock_timestamp(),p_valid_until
  ) RETURNING * INTO v_offer;

  INSERT INTO public.supplier_product_price_history(
    offer_id,previous_price_minor,new_price_minor,currency_code,change_reason,changed_by
  ) VALUES(v_offer.id,NULL,p_supplier_price_minor,v_currency,'Initial supplier offer submission',p_actor_user_id);

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES(
    p_supplier_id,p_actor_user_id,v_member.id,'offer_submitted','offer',v_offer.id,
    jsonb_build_object('product_id',p_product_id,'variant_id',p_variant_id,
      'currency_code',v_currency,'supplier_price_minor',p_supplier_price_minor,
      'request_id',p_request_id)
  );

  v_offer.offer_status:='submitted';
  v_offer.approved_by:=NULL;
  v_offer.approved_at:=NULL;
  INSERT INTO public.supplier_catalogue_requests(
    idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,target_id,result
  ) VALUES(
    p_idempotency_key,p_supplier_id,p_actor_user_id,'offer_existing',p_payload_hash,v_offer.id,
    jsonb_build_object('offer_id',v_offer.id,'offer_reference',v_offer.offer_reference,'offer_status',v_offer.offer_status)
  );
  RETURN jsonb_build_object('offer_id',v_offer.id,'offer_reference',v_offer.offer_reference,'offer_status',v_offer.offer_status,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_supplier_catalogue_offer_atomic(UUID,UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,BIGINT,INTEGER,BIGINT,TEXT,INTEGER,TIMESTAMPTZ,UUID,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_supplier_catalogue_offer_atomic(UUID,UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,BIGINT,INTEGER,BIGINT,TEXT,INTEGER,TIMESTAMPTZ,UUID,TEXT,TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.submit_supplier_product_proposal_atomic(
  p_actor_user_id UUID,
  p_supplier_id UUID,
  p_product_name TEXT,
  p_category_id UUID,
  p_brand_name TEXT,
  p_description TEXT,
  p_product_type TEXT,
  p_specifications JSONB,
  p_supplier_sku TEXT,
  p_barcode TEXT,
  p_currency_code TEXT,
  p_supplier_price_minor BIGINT,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_request_id TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_member public.supplier_members%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_category public.marketplace_categories%ROWTYPE;
  v_existing public.supplier_catalogue_requests%ROWTYPE;
  v_submission public.supplier_product_submissions%ROWTYPE;
  v_name TEXT:=btrim(COALESCE(p_product_name,''));
  v_brand TEXT:=NULLIF(btrim(p_brand_name),'');
  v_description TEXT:=NULLIF(btrim(p_description),'');
  v_sku TEXT:=NULLIF(btrim(p_supplier_sku),'');
  v_barcode TEXT:=NULLIF(btrim(p_barcode),'');
  v_currency TEXT:=NULLIF(upper(btrim(COALESCE(p_currency_code,''))),'');
BEGIN
  IF p_actor_user_id IS NULL OR p_supplier_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR length(v_name) NOT BETWEEN 2 AND 250
     OR (v_brand IS NOT NULL AND length(v_brand)>150)
     OR (v_description IS NOT NULL AND length(v_description)>4000)
     OR p_product_type IS NULL OR p_product_type NOT IN ('physical','digital','voucher','subscription','service')
     OR p_specifications IS NULL OR jsonb_typeof(p_specifications)<>'object' OR octet_length(p_specifications::TEXT)>12000
     OR (v_sku IS NOT NULL AND length(v_sku)>100)
     OR (v_barcode IS NOT NULL AND length(v_barcode)>100)
     OR (v_currency IS NOT NULL AND v_currency !~ '^[A-Z]{3}$')
     OR (p_supplier_price_minor IS NOT NULL AND p_supplier_price_minor<0)
     OR (p_request_id IS NOT NULL AND length(p_request_id)>100) THEN
    RAISE EXCEPTION 'New product proposal details are invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_member FROM public.supplier_members
  WHERE supplier_id=p_supplier_id AND user_id=p_actor_user_id AND membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR (v_member.member_role NOT IN ('owner','manager') AND NOT v_member.can_manage_products) THEN
    RAISE EXCEPTION 'Supplier product-management permission is required.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_supplier FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND OR v_supplier.supplier_status<>'active' OR v_supplier.verification_status<>'verified' OR v_supplier.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'Only active, verified suppliers with a signed agreement may submit product proposals.' USING ERRCODE='42501';
  END IF;
  IF p_category_id IS NOT NULL THEN
    SELECT * INTO v_category FROM public.marketplace_categories WHERE id=p_category_id AND is_active=TRUE FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active product category.' USING ERRCODE='22023'; END IF;
  END IF;
  IF v_currency IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.currencies WHERE currency_code=v_currency AND is_active=TRUE) THEN
    RAISE EXCEPTION 'Choose an active proposal currency.' USING ERRCODE='22023';
  END IF;
  IF p_supplier_price_minor IS NOT NULL AND v_currency IS NULL THEN
    RAISE EXCEPTION 'An indicative price requires a currency.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_existing FROM public.supplier_catalogue_requests WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_existing.supplier_id<>p_supplier_id OR v_existing.actor_user_id<>p_actor_user_id
       OR v_existing.action_type<>'propose_new' OR v_existing.payload_hash<>p_payload_hash THEN
      RAISE EXCEPTION 'Product proposal idempotency key conflicts with another request.' USING ERRCODE='23505';
    END IF;
    RETURN v_existing.result || jsonb_build_object('replayed',TRUE);
  END IF;

  INSERT INTO public.supplier_product_submissions(
    submission_reference,supplier_id,submitted_by,proposed_category_id,proposed_product_name,
    proposed_brand_name,proposed_description,proposed_product_type,proposed_specifications,
    proposed_sku,proposed_barcode,proposed_currency_code,proposed_supplier_price_minor,submission_status
  ) VALUES(
    'SP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,14)),p_supplier_id,p_actor_user_id,
    p_category_id,v_name,v_brand,v_description,p_product_type,p_specifications,v_sku,v_barcode,
    v_currency,p_supplier_price_minor,'submitted'
  ) RETURNING * INTO v_submission;

  INSERT INTO public.supplier_activity_events(
    supplier_id,actor_user_id,actor_supplier_member_id,event_type,target_type,target_id,details
  ) VALUES(
    p_supplier_id,p_actor_user_id,v_member.id,'product_submitted','product',v_submission.id,
    jsonb_build_object('submission_reference',v_submission.submission_reference,'product_name',v_name,'request_id',p_request_id)
  );

  INSERT INTO public.supplier_catalogue_requests(
    idempotency_key,supplier_id,actor_user_id,action_type,payload_hash,target_id,result
  ) VALUES(
    p_idempotency_key,p_supplier_id,p_actor_user_id,'propose_new',p_payload_hash,v_submission.id,
    jsonb_build_object('submission_id',v_submission.id,'submission_reference',v_submission.submission_reference,'submission_status',v_submission.submission_status)
  );
  RETURN jsonb_build_object('submission_id',v_submission.id,'submission_reference',v_submission.submission_reference,'submission_status',v_submission.submission_status,'replayed',FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_supplier_product_proposal_atomic(UUID,UUID,TEXT,UUID,TEXT,TEXT,TEXT,JSONB,TEXT,TEXT,TEXT,BIGINT,UUID,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_supplier_product_proposal_atomic(UUID,UUID,TEXT,UUID,TEXT,TEXT,TEXT,JSONB,TEXT,TEXT,TEXT,BIGINT,UUID,TEXT,TEXT)
  TO service_role;

COMMIT;
