-- Stage 9.5.130: tenant-scoped merchant store and retail listing submissions.
BEGIN;

ALTER TABLE public.marketplace_merchant_activity_events
  DROP CONSTRAINT IF EXISTS marketplace_merchant_activity_events_event_type_check;
ALTER TABLE public.marketplace_merchant_activity_events
  ADD CONSTRAINT marketplace_merchant_activity_events_event_type_check
  CHECK (event_type IN (
    'invitation_created','invitation_accepted','invitation_revoked','invitation_expired',
    'membership_created','store_submitted','store_updated','listing_submitted','listing_updated'
  ));

ALTER TABLE public.marketplace_merchant_activity_events
  DROP CONSTRAINT IF EXISTS marketplace_merchant_activity_events_target_type_check;
ALTER TABLE public.marketplace_merchant_activity_events
  ADD CONSTRAINT marketplace_merchant_activity_events_target_type_check
  CHECK (target_type IN ('invitation','membership','store','listing'));

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_portal_submission_requests (
  idempotency_key UUID PRIMARY KEY,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  target_type TEXT NOT NULL CHECK (target_type IN ('store','listing')),
  target_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.marketplace_merchant_portal_submission_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.marketplace_merchant_portal_submission_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_portal_submission_requests TO service_role;

CREATE OR REPLACE FUNCTION public.submit_marketplace_merchant_store_atomic(
  p_actor_user_id UUID,
  p_membership_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_store_reference TEXT,
  p_store_name TEXT,
  p_address_line_1 TEXT,
  p_address_line_2 TEXT,
  p_city_id UUID,
  p_postal_code TEXT,
  p_public_phone TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(store_id UUID, store_reference TEXT, store_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_request public.marketplace_merchant_portal_submission_requests%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_membership_id IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_store_reference IS NULL OR p_store_reference !~ '^[A-Z0-9][A-Z0-9-]{2,31}$'
     OR p_store_name IS NULL OR length(trim(p_store_name)) NOT BETWEEN 2 AND 160
     OR p_address_line_1 IS NULL OR length(trim(p_address_line_1)) NOT BETWEEN 4 AND 250
     OR (p_address_line_2 IS NOT NULL AND length(trim(p_address_line_2)) > 250)
     OR p_city_id IS NULL
     OR (p_postal_code IS NOT NULL AND length(trim(p_postal_code)) > 20)
     OR (p_public_phone IS NOT NULL AND length(trim(p_public_phone)) NOT BETWEEN 7 AND 30) THEN
    RAISE EXCEPTION 'Invalid merchant store submission.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships AS membership
  WHERE membership.id=p_membership_id AND membership.user_id=p_actor_user_id
    AND membership.membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant role cannot submit store locations.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants AS merchant
  WHERE merchant.id=v_membership.merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'The merchant account is not eligible to submit store locations.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_portal_submission_requests(
    idempotency_key,payload_hash,actor_user_id,merchant_id,target_type
  ) VALUES (p_idempotency_key,p_payload_hash,p_actor_user_id,v_merchant.id,'store')
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request
  FROM public.marketplace_merchant_portal_submission_requests AS request_row
  WHERE request_row.idempotency_key=p_idempotency_key FOR UPDATE;

  IF NOT FOUND OR v_request.payload_hash<>p_payload_hash
     OR v_request.actor_user_id<>p_actor_user_id OR v_request.merchant_id<>v_merchant.id
     OR v_request.target_type<>'store' THEN
    RAISE EXCEPTION 'Store submission idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.target_id IS NOT NULL THEN
    SELECT * INTO v_store FROM public.marketplace_merchant_stores AS store
    WHERE store.id=v_request.target_id;
    RETURN QUERY SELECT v_store.id,v_store.store_reference,v_store.store_status,FALSE;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.cities AS city
    JOIN public.states AS state ON state.id=city.state_id
    JOIN public.countries AS country ON country.id=state.country_id
    WHERE city.id=p_city_id AND city.is_active=TRUE
      AND state.is_active=TRUE AND country.is_active=TRUE AND country.iso2='NG'
  ) THEN
    RAISE EXCEPTION 'Choose an active city in Nigeria.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_stores(
    merchant_id,store_reference,store_name,address_line_1,address_line_2,
    city_id,postal_code,public_phone,store_status
  ) VALUES (
    v_merchant.id,upper(trim(p_store_reference)),trim(p_store_name),
    trim(p_address_line_1),NULLIF(trim(p_address_line_2),''),
    p_city_id,NULLIF(trim(p_postal_code),''),NULLIF(trim(p_public_phone),''),
    'pending'
  ) RETURNING * INTO v_store;

  UPDATE public.marketplace_merchant_portal_submission_requests
  SET target_id=v_store.id WHERE idempotency_key=p_idempotency_key;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_merchant.id,p_actor_user_id,v_membership.id,'store_submitted','store',v_store.id,
    jsonb_build_object('store_reference',v_store.store_reference,'city_id',v_store.city_id,'store_status',v_store.store_status,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_store.id,v_store.store_reference,v_store.store_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_marketplace_merchant_store_by_member_atomic(
  p_actor_user_id UUID,
  p_membership_id UUID,
  p_store_id UUID,
  p_store_name TEXT,
  p_address_line_1 TEXT,
  p_address_line_2 TEXT,
  p_city_id UUID,
  p_postal_code TEXT,
  p_public_phone TEXT,
  p_expected_updated_at TIMESTAMPTZ,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(store_id UUID, store_reference TEXT, store_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_old JSONB;
BEGIN
  IF p_actor_user_id IS NULL OR p_membership_id IS NULL OR p_store_id IS NULL
     OR p_store_name IS NULL OR length(trim(p_store_name)) NOT BETWEEN 2 AND 160
     OR p_address_line_1 IS NULL OR length(trim(p_address_line_1)) NOT BETWEEN 4 AND 250
     OR (p_address_line_2 IS NOT NULL AND length(trim(p_address_line_2)) > 250)
     OR p_city_id IS NULL OR p_expected_updated_at IS NULL
     OR (p_postal_code IS NOT NULL AND length(trim(p_postal_code)) > 20)
     OR (p_public_phone IS NOT NULL AND length(trim(p_public_phone)) NOT BETWEEN 7 AND 30) THEN
    RAISE EXCEPTION 'Invalid merchant store update.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships AS membership
  WHERE membership.id=p_membership_id AND membership.user_id=p_actor_user_id
    AND membership.membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant role cannot update store locations.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants AS merchant
  WHERE merchant.id=v_membership.merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'The merchant account is not eligible to update store locations.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_store FROM public.marketplace_merchant_stores AS store
  WHERE store.id=p_store_id AND store.merchant_id=v_merchant.id FOR UPDATE;
  IF NOT FOUND OR v_store.store_status IN ('closed','suspended') THEN
    RAISE EXCEPTION 'The store is not available for merchant updates.' USING ERRCODE = '22023';
  END IF;
  IF v_store.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'The store changed since it was loaded. Refresh and retry.' USING ERRCODE = '40001';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.cities AS city
    JOIN public.states AS state ON state.id=city.state_id
    JOIN public.countries AS country ON country.id=state.country_id
    WHERE city.id=p_city_id AND city.is_active=TRUE
      AND state.is_active=TRUE AND country.is_active=TRUE AND country.iso2='NG'
  ) THEN
    RAISE EXCEPTION 'Choose an active city in Nigeria.' USING ERRCODE = '22023';
  END IF;

  v_old := jsonb_build_object('store_name',v_store.store_name,'address_line_1',v_store.address_line_1,
    'address_line_2',v_store.address_line_2,'city_id',v_store.city_id,'postal_code',v_store.postal_code,
    'public_phone',v_store.public_phone,'store_status',v_store.store_status);

  UPDATE public.marketplace_merchant_stores
  SET store_name=trim(p_store_name),address_line_1=trim(p_address_line_1),
      address_line_2=NULLIF(trim(p_address_line_2),''),city_id=p_city_id,
      postal_code=NULLIF(trim(p_postal_code),''),public_phone=NULLIF(trim(p_public_phone),''),
      store_status='pending',updated_at=now()
  WHERE id=v_store.id RETURNING * INTO v_store;

  UPDATE public.marketplace_merchant_product_listings AS listing
  SET listing_status='under_review',updated_at=now()
  WHERE listing.store_id=v_store.id AND listing.listing_status='published';

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_merchant.id,p_actor_user_id,v_membership.id,'store_updated','store',v_store.id,
    jsonb_build_object('old',v_old,'new',jsonb_build_object('store_name',v_store.store_name,'city_id',v_store.city_id,'store_status',v_store.store_status),'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_store.id,v_store.store_reference,v_store.store_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_marketplace_merchant_listing_atomic(
  p_actor_user_id UUID,
  p_membership_id UUID,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_store_id UUID,
  p_product_id UUID,
  p_retail_price_minor BIGINT,
  p_availability_status TEXT,
  p_fulfilment_modes TEXT[],
  p_gift_order_supported BOOLEAN,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(listing_id UUID, listing_reference TEXT, listing_status TEXT, created BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_request public.marketplace_merchant_portal_submission_requests%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_membership_id IS NULL
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_store_id IS NULL OR p_product_id IS NULL
     OR p_retail_price_minor IS NULL OR p_retail_price_minor<=0 OR p_retail_price_minor>9007199254740991
     OR p_availability_status IS NULL OR p_availability_status NOT IN ('available','limited','out_of_stock','preorder','made_to_order','unknown')
     OR p_fulfilment_modes IS NULL OR cardinality(p_fulfilment_modes)=0 OR cardinality(p_fulfilment_modes)>2
     OR NOT (p_fulfilment_modes <@ ARRAY['delivery','collection']::TEXT[])
     OR p_gift_order_supported IS NULL THEN
    RAISE EXCEPTION 'Invalid merchant product listing submission.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships AS membership
  WHERE membership.id=p_membership_id AND membership.user_id=p_actor_user_id
    AND membership.membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','catalog_manager') THEN
    RAISE EXCEPTION 'This merchant role cannot submit product listings.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants AS merchant
  WHERE merchant.id=v_membership.merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'The merchant account is not eligible to submit product listings.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_portal_submission_requests(
    idempotency_key,payload_hash,actor_user_id,merchant_id,target_type
  ) VALUES (p_idempotency_key,p_payload_hash,p_actor_user_id,v_merchant.id,'listing')
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request
  FROM public.marketplace_merchant_portal_submission_requests AS request_row
  WHERE request_row.idempotency_key=p_idempotency_key FOR UPDATE;
  IF NOT FOUND OR v_request.payload_hash<>p_payload_hash
     OR v_request.actor_user_id<>p_actor_user_id OR v_request.merchant_id<>v_merchant.id
     OR v_request.target_type<>'listing' THEN
    RAISE EXCEPTION 'Listing submission idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.target_id IS NOT NULL THEN
    SELECT * INTO v_listing FROM public.marketplace_merchant_product_listings AS listing
    WHERE listing.id=v_request.target_id;
    RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_store FROM public.marketplace_merchant_stores AS store
  WHERE store.id=p_store_id AND store.merchant_id=v_merchant.id FOR UPDATE;
  IF NOT FOUND OR v_store.store_status<>'active' THEN
    RAISE EXCEPTION 'Choose an active store belonging to this merchant.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_product FROM public.marketplace_products AS product
  WHERE product.id=p_product_id FOR SHARE;
  IF NOT FOUND OR v_product.product_status<>'published'
     OR v_product.is_marketplace_eligible IS DISTINCT FROM TRUE
     OR (p_gift_order_supported AND v_product.is_gift_eligible IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'The selected Rewario Marketplace product is not eligible for this listing.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_product_listings(
    store_id,product_id,listing_reference,retail_price_minor,currency_code,
    availability_status,fulfilment_modes,gift_order_supported,listing_status,
    price_checked_at,availability_checked_at,valid_until
  ) VALUES (
    v_store.id,p_product_id,'ML-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    p_retail_price_minor,'NGN',p_availability_status,p_fulfilment_modes,
    p_gift_order_supported,'under_review',now(),now(),now()+interval '24 hours'
  ) RETURNING * INTO v_listing;

  UPDATE public.marketplace_merchant_portal_submission_requests
  SET target_id=v_listing.id WHERE idempotency_key=p_idempotency_key;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_merchant.id,p_actor_user_id,v_membership.id,'listing_submitted','listing',v_listing.id,
    jsonb_build_object('store_id',v_store.id,'product_id',p_product_id,'retail_price_minor',v_listing.retail_price_minor,
      'availability_status',v_listing.availability_status,'listing_status',v_listing.listing_status,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_marketplace_merchant_listing_by_member_atomic(
  p_actor_user_id UUID,
  p_membership_id UUID,
  p_listing_id UUID,
  p_retail_price_minor BIGINT,
  p_availability_status TEXT,
  p_fulfilment_modes TEXT[],
  p_gift_order_supported BOOLEAN,
  p_expected_updated_at TIMESTAMPTZ,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(listing_id UUID, listing_reference TEXT, listing_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_membership_id IS NULL OR p_listing_id IS NULL
     OR p_retail_price_minor IS NULL OR p_retail_price_minor<=0 OR p_retail_price_minor>9007199254740991
     OR p_availability_status IS NULL OR p_availability_status NOT IN ('available','limited','out_of_stock','preorder','made_to_order','unknown')
     OR p_fulfilment_modes IS NULL OR cardinality(p_fulfilment_modes)=0 OR cardinality(p_fulfilment_modes)>2
     OR NOT (p_fulfilment_modes <@ ARRAY['delivery','collection']::TEXT[])
     OR p_gift_order_supported IS NULL OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Invalid merchant product listing update.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships AS membership
  WHERE membership.id=p_membership_id AND membership.user_id=p_actor_user_id
    AND membership.membership_status='active'
  FOR UPDATE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','catalog_manager') THEN
    RAISE EXCEPTION 'This merchant role cannot update product listings.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants AS merchant
  WHERE merchant.id=v_membership.merchant_id FOR UPDATE;
  IF NOT FOUND OR v_merchant.merchant_status<>'active'
     OR v_merchant.verification_status<>'verified' OR v_merchant.agreement_status<>'signed' THEN
    RAISE EXCEPTION 'The merchant account is not eligible to update product listings.' USING ERRCODE = '22023';
  END IF;

  SELECT store.* INTO v_store
  FROM public.marketplace_merchant_stores AS store
  JOIN public.marketplace_merchant_product_listings AS listing ON listing.store_id=store.id
  WHERE listing.id=p_listing_id AND store.merchant_id=v_merchant.id
  FOR UPDATE OF store;
  IF NOT FOUND OR v_store.store_status<>'active' THEN
    RAISE EXCEPTION 'The listing store is not active.' USING ERRCODE = '22023';
  END IF;

  SELECT listing.* INTO v_listing
  FROM public.marketplace_merchant_product_listings AS listing
  WHERE listing.id=p_listing_id AND listing.store_id=v_store.id
  FOR UPDATE;
  IF NOT FOUND OR v_listing.listing_status IN ('archived','suspended') THEN
    RAISE EXCEPTION 'This listing is not available for merchant updates.' USING ERRCODE = '22023';
  END IF;
  IF v_listing.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'The listing changed since it was loaded. Refresh and retry.' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_product FROM public.marketplace_products AS product
  WHERE product.id=v_listing.product_id FOR SHARE;
  IF NOT FOUND OR v_product.product_status<>'published'
     OR v_product.is_marketplace_eligible IS DISTINCT FROM TRUE
     OR (p_gift_order_supported AND v_product.is_gift_eligible IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'The Rewario Marketplace product is no longer eligible.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.marketplace_merchant_product_listings
  SET retail_price_minor=p_retail_price_minor,currency_code='NGN',
      availability_status=p_availability_status,fulfilment_modes=p_fulfilment_modes,
      gift_order_supported=p_gift_order_supported,listing_status='under_review',
      price_checked_at=now(),availability_checked_at=now(),
      valid_until=now()+interval '24 hours',updated_at=now()
  WHERE id=v_listing.id RETURNING * INTO v_listing;

  INSERT INTO public.marketplace_merchant_activity_events(
    merchant_id,actor_user_id,actor_membership_id,event_type,target_type,target_id,details
  ) VALUES (
    v_merchant.id,p_actor_user_id,v_membership.id,'listing_updated','listing',v_listing.id,
    jsonb_build_object('store_id',v_store.id,'retail_price_minor',v_listing.retail_price_minor,
      'availability_status',v_listing.availability_status,'listing_status',v_listing.listing_status,'request_id',p_request_id)
  );

  RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_marketplace_merchant_store_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_merchant_store_by_member_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TIMESTAMPTZ,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_marketplace_merchant_listing_atomic(UUID,UUID,UUID,TEXT,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_merchant_listing_by_member_atomic(UUID,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TIMESTAMPTZ,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.submit_marketplace_merchant_store_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.update_marketplace_merchant_store_by_member_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TIMESTAMPTZ,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_marketplace_merchant_listing_atomic(UUID,UUID,UUID,TEXT,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.update_marketplace_merchant_listing_by_member_atomic(UUID,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TIMESTAMPTZ,TEXT)
  TO service_role;

COMMENT ON TABLE public.marketplace_merchant_portal_submission_requests IS
'Private idempotency records for merchant-portal store and listing submissions. Merchant users never receive direct table write access.';
COMMENT ON FUNCTION public.submit_marketplace_merchant_listing_atomic(UUID,UUID,UUID,TEXT,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT) IS
'Merchant team listing submission. It always enters under_review; merchant users cannot approve or publish their own listings.';

COMMIT;
