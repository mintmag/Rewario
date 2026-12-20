-- Stage 9.5.128: merchant store registration and retail listing governance.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES
  ('manage_marketplace_stores', 'Register and maintain merchant store locations.'),
  ('approve_marketplace_stores', 'Approve, suspend or close merchant store locations.'),
  ('manage_marketplace_listings', 'Create and maintain merchant retail product listings and indicative prices.'),
  ('approve_marketplace_listings', 'Approve, reject, suspend or archive merchant retail product listings.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES
  ('marketplace_manager', 'manage_marketplace_stores'),
  ('marketplace_manager', 'manage_marketplace_listings'),
  ('super_admin', 'manage_marketplace_stores'),
  ('super_admin', 'approve_marketplace_stores'),
  ('super_admin', 'manage_marketplace_listings'),
  ('super_admin', 'approve_marketplace_listings')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_store_create_requests (
  idempotency_key UUID PRIMARY KEY,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  actor_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  store_id UUID REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.marketplace_merchant_listing_create_requests (
  idempotency_key UUID PRIMARY KEY,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  actor_admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  listing_id UUID REFERENCES public.marketplace_merchant_product_listings(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.marketplace_merchant_store_create_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_merchant_listing_create_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.marketplace_merchant_store_create_requests,
  public.marketplace_merchant_listing_create_requests
FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_store_create_requests,
  public.marketplace_merchant_listing_create_requests TO service_role;

-- Store and listing writes are now restricted to audited atomic RPCs.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.marketplace_merchant_stores,
  public.marketplace_merchant_product_listings FROM service_role;
GRANT SELECT ON TABLE public.marketplace_merchant_stores,
  public.marketplace_merchant_product_listings TO service_role;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_store_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_idempotency_key UUID,
  p_payload_hash TEXT,
  p_merchant_id UUID,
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
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_request public.marketplace_merchant_store_create_requests%ROWTYPE;
  v_inserted INTEGER := 0;
BEGIN
  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_merchant_id IS NULL
     OR p_store_reference IS NULL OR p_store_reference !~ '^[A-Z0-9][A-Z0-9-]{2,31}$'
     OR p_store_name IS NULL OR length(trim(p_store_name)) NOT BETWEEN 2 AND 160
     OR p_address_line_1 IS NULL OR length(trim(p_address_line_1)) NOT BETWEEN 4 AND 250
     OR (p_address_line_2 IS NOT NULL AND length(trim(p_address_line_2)) > 250)
     OR p_city_id IS NULL
     OR (p_postal_code IS NOT NULL AND length(trim(p_postal_code)) > 20)
     OR (p_public_phone IS NOT NULL AND length(trim(p_public_phone)) NOT BETWEEN 7 AND 30) THEN
    RAISE EXCEPTION 'Invalid merchant store registration details.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_store_create_requests(
    idempotency_key, payload_hash, actor_admin_user_id, merchant_id
  ) VALUES (p_idempotency_key, p_payload_hash, p_admin_user_id, p_merchant_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request
  FROM public.marketplace_merchant_store_create_requests
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_request.actor_admin_user_id <> p_admin_user_id
     OR v_request.payload_hash <> p_payload_hash
     OR v_request.merchant_id <> p_merchant_id THEN
    RAISE EXCEPTION 'Store creation idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.store_id IS NOT NULL THEN
    SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id = v_request.store_id;
    RETURN QUERY SELECT v_store.id, v_store.store_reference, v_store.store_status, FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants
  WHERE id = p_merchant_id
  FOR UPDATE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed' THEN
    RAISE EXCEPTION 'Only active merchants with verified status and a signed agreement may register stores.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.cities AS city
    JOIN public.states AS state ON state.id = city.state_id
    JOIN public.countries AS country ON country.id = state.country_id
    WHERE city.id = p_city_id
      AND city.is_active = TRUE
      AND state.is_active = TRUE
      AND country.is_active = TRUE
      AND country.iso2 = 'NG'
  ) THEN
    RAISE EXCEPTION 'Choose an active city in Nigeria.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_stores(
    merchant_id, store_reference, store_name, address_line_1,
    address_line_2, city_id, postal_code, public_phone, store_status
  ) VALUES (
    p_merchant_id, upper(trim(p_store_reference)), trim(p_store_name),
    trim(p_address_line_1), NULLIF(trim(p_address_line_2), ''),
    p_city_id, NULLIF(trim(p_postal_code), ''), NULLIF(trim(p_public_phone), ''),
    'pending'
  )
  RETURNING * INTO v_store;

  UPDATE public.marketplace_merchant_store_create_requests
  SET store_id = v_store.id
  WHERE idempotency_key = p_idempotency_key;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create', 'merchant_governance', 'merchant_store',
    v_store.id::text, TRUE, NULL,
    'Registered a pending merchant store location.',
    NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'store_reference',v_store.store_reference,'store_status',v_store.store_status,'city_id',v_store.city_id),
    p_request_id, NULL,
    jsonb_build_object('merchant_reference',v_merchant.merchant_reference)
  );

  v_inserted := 1;
  RETURN QUERY SELECT v_store.id, v_store.store_reference, v_store.store_status, v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_marketplace_merchant_store_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_store_id UUID,
  p_store_name TEXT,
  p_address_line_1 TEXT,
  p_address_line_2 TEXT,
  p_city_id UUID,
  p_postal_code TEXT,
  p_public_phone TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(store_id UUID, store_reference TEXT, store_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_old JSONB;
BEGIN
  IF p_admin_user_id IS NULL OR p_store_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_store_name IS NULL OR length(trim(p_store_name)) NOT BETWEEN 2 AND 160
     OR p_address_line_1 IS NULL OR length(trim(p_address_line_1)) NOT BETWEEN 4 AND 250
     OR (p_address_line_2 IS NOT NULL AND length(trim(p_address_line_2)) > 250)
     OR p_city_id IS NULL
     OR (p_postal_code IS NOT NULL AND length(trim(p_postal_code)) > 20)
     OR (p_public_phone IS NOT NULL AND length(trim(p_public_phone)) NOT BETWEEN 7 AND 30) THEN
    RAISE EXCEPTION 'Invalid merchant store update.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id
  FROM public.marketplace_merchant_stores
  WHERE id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store was not found.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id = v_merchant_id FOR UPDATE;
  SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id = p_store_id FOR UPDATE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
     OR v_store.store_status IN ('closed','suspended') THEN
    RAISE EXCEPTION 'This merchant or store is not eligible for store updates.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.cities AS city
    JOIN public.states AS state ON state.id = city.state_id
    JOIN public.countries AS country ON country.id = state.country_id
    WHERE city.id = p_city_id
      AND city.is_active = TRUE AND state.is_active = TRUE
      AND country.is_active = TRUE AND country.iso2 = 'NG'
  ) THEN
    RAISE EXCEPTION 'Choose an active city in Nigeria.' USING ERRCODE = '22023';
  END IF;

  v_old := jsonb_build_object(
    'store_name',v_store.store_name,'address_line_1',v_store.address_line_1,
    'address_line_2',v_store.address_line_2,'city_id',v_store.city_id,
    'postal_code',v_store.postal_code,'public_phone',v_store.public_phone,
    'store_status',v_store.store_status
  );

  UPDATE public.marketplace_merchant_stores AS store
  SET store_name=trim(p_store_name),
      address_line_1=trim(p_address_line_1),
      address_line_2=NULLIF(trim(p_address_line_2),''),
      city_id=p_city_id,
      postal_code=NULLIF(trim(p_postal_code),''),
      public_phone=NULLIF(trim(p_public_phone),''),
      store_status=CASE WHEN store.store_status='active' THEN 'pending' ELSE store.store_status END,
      updated_at=now()
  WHERE store.id=v_store.id
  RETURNING store.* INTO v_store;

  UPDATE public.marketplace_merchant_product_listings
  SET listing_status='under_review', updated_at=now()
  WHERE store_id=v_store.id AND listing_status='published';

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update', 'merchant_governance', 'merchant_store',
    v_store.id::text, TRUE, NULL,
    'Updated merchant store details; active store/listings returned to review.',
    v_old,
    jsonb_build_object('store_name',v_store.store_name,'address_line_1',v_store.address_line_1,'address_line_2',v_store.address_line_2,'city_id',v_store.city_id,'postal_code',v_store.postal_code,'public_phone',v_store.public_phone,'store_status',v_store.store_status),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id)
  );

  RETURN QUERY SELECT v_store.id, v_store.store_reference, v_store.store_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_marketplace_merchant_store_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_store_id UUID,
  p_decision TEXT,
  p_review_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(store_id UUID, store_reference TEXT, store_status TEXT, merchant_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_next_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_store_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_decision IS NULL OR p_decision NOT IN ('activate','reject','suspend','close')
     OR (p_decision <> 'activate' AND (p_review_note IS NULL OR length(trim(p_review_note)) NOT BETWEEN 10 AND 1000)) THEN
    RAISE EXCEPTION 'Invalid merchant store review decision.' USING ERRCODE = '22023';
  END IF;

  SELECT store_lookup.merchant_id INTO v_merchant_id FROM public.marketplace_merchant_stores AS store_lookup WHERE store_lookup.id=p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store was not found.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id=p_store_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Store was not found.' USING ERRCODE = '22023'; END IF;

  IF p_decision = 'activate' THEN
    IF v_merchant.merchant_status <> 'active'
       OR v_merchant.verification_status <> 'verified'
       OR v_merchant.agreement_status <> 'signed'
       OR v_store.store_status NOT IN ('pending','inactive','suspended') THEN
      RAISE EXCEPTION 'Only a pending/inactive store of an active, verified, contracted merchant may be activated.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'active';
  ELSIF p_decision = 'reject' THEN
    IF v_store.store_status NOT IN ('pending','inactive') THEN
      RAISE EXCEPTION 'Only a pending or inactive store can be rejected.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'inactive';
  ELSIF p_decision = 'suspend' THEN
    IF v_store.store_status NOT IN ('active','pending') THEN
      RAISE EXCEPTION 'Only an active or pending store can be suspended.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'suspended';
  ELSE
    IF v_store.store_status = 'closed' THEN
      RETURN QUERY SELECT v_store.id, v_store.store_reference, v_store.store_status, v_merchant.id;
      RETURN;
    END IF;
    v_next_status := 'closed';
  END IF;

  UPDATE public.marketplace_merchant_stores
  SET store_status=v_next_status, updated_at=now()
  WHERE id=v_store.id
  RETURNING * INTO v_store;

  IF v_next_status <> 'active' THEN
    UPDATE public.marketplace_merchant_product_listings
    SET listing_status='suspended', updated_at=now()
    WHERE store_id=v_store.id AND listing_status='published';
  END IF;

  PERFORM public.record_admin_activity(
    p_admin_user_id, p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve', 'merchant_governance', 'merchant_store',
    v_store.id::text, TRUE, NULL,
    'Reviewed merchant store status.',
    jsonb_build_object('store_status',CASE WHEN p_decision='activate' THEN 'pending/inactive' ELSE 'active/pending' END),
    jsonb_build_object('store_status',v_store.store_status,'review_note',p_review_note),
    p_request_id, NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'decision',p_decision)
  );

  RETURN QUERY SELECT v_store.id, v_store.store_reference, v_store.store_status, v_merchant.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_marketplace_merchant_listing_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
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
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_request public.marketplace_merchant_listing_create_requests%ROWTYPE;
BEGIN
  IF p_admin_user_id IS NULL OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_idempotency_key IS NULL OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_store_id IS NULL OR p_product_id IS NULL
     OR p_retail_price_minor IS NULL OR p_retail_price_minor <= 0
     OR p_availability_status IS NULL OR p_retail_price_minor > 9007199254740991
     OR p_availability_status IS NULL OR p_availability_status NOT IN ('available','limited','out_of_stock','preorder','made_to_order','unknown')
     OR p_fulfilment_modes IS NULL OR cardinality(p_fulfilment_modes) = 0
     OR NOT (p_fulfilment_modes <@ ARRAY['delivery','collection']::TEXT[])
     OR p_gift_order_supported IS NULL THEN
    RAISE EXCEPTION 'Invalid merchant product listing details.' USING ERRCODE = '22023';
  END IF;

  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_stores WHERE id=p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store was not found.' USING ERRCODE = '22023'; END IF;

  INSERT INTO public.marketplace_merchant_listing_create_requests(
    idempotency_key,payload_hash,actor_admin_user_id,merchant_id,store_id
  ) VALUES (p_idempotency_key,p_payload_hash,p_admin_user_id,v_merchant_id,p_store_id)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_request
  FROM public.marketplace_merchant_listing_create_requests
  WHERE idempotency_key=p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND OR v_request.actor_admin_user_id <> p_admin_user_id
     OR v_request.payload_hash <> p_payload_hash
     OR v_request.merchant_id <> v_merchant_id OR v_request.store_id <> p_store_id THEN
    RAISE EXCEPTION 'Listing creation idempotency key was used for a different request.' USING ERRCODE = '22023';
  END IF;

  IF v_request.listing_id IS NOT NULL THEN
    SELECT * INTO v_listing FROM public.marketplace_merchant_product_listings WHERE id=v_request.listing_id;
    RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,FALSE;
    RETURN;
  END IF;

  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id=p_store_id FOR UPDATE;
  SELECT * INTO v_product FROM public.marketplace_products WHERE id=p_product_id FOR SHARE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified' OR v_merchant.agreement_status <> 'signed'
     OR v_store.store_status <> 'active'
     OR v_product.product_status <> 'published' OR v_product.is_marketplace_eligible IS DISTINCT FROM TRUE
     OR (p_gift_order_supported AND v_product.is_gift_eligible IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'Store, merchant or product is not eligible for a new listing.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.marketplace_merchant_product_listings(
    store_id,product_id,listing_reference,retail_price_minor,currency_code,
    availability_status,fulfilment_modes,gift_order_supported,listing_status,
    price_checked_at,availability_checked_at,valid_until
  ) VALUES (
    v_store.id,p_product_id,
    'ML-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    p_retail_price_minor,'NGN',p_availability_status,p_fulfilment_modes,
    p_gift_order_supported,'under_review',now(),now(),now()+interval '24 hours'
  )
  RETURNING * INTO v_listing;

  UPDATE public.marketplace_merchant_listing_create_requests
  SET listing_id=v_listing.id
  WHERE idempotency_key=p_idempotency_key;

  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'create','merchant_governance','merchant_product_listing',
    v_listing.id::text,TRUE,NULL,
    'Created a merchant product listing pending approval.',
    NULL,
    jsonb_build_object('store_id',v_store.id,'product_id',p_product_id,'retail_price_minor',v_listing.retail_price_minor,'currency_code',v_listing.currency_code,'listing_status',v_listing.listing_status),
    p_request_id,NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'listing_reference',v_listing.listing_reference)
  );

  RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_marketplace_merchant_listing_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_listing_id UUID,
  p_retail_price_minor BIGINT,
  p_availability_status TEXT,
  p_fulfilment_modes TEXT[],
  p_gift_order_supported BOOLEAN,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(listing_id UUID, listing_reference TEXT, listing_status TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_old JSONB;
BEGIN
  IF p_admin_user_id IS NULL OR p_listing_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_retail_price_minor IS NULL OR p_retail_price_minor <= 0 OR p_retail_price_minor > 9007199254740991
     OR p_availability_status IS NULL OR p_availability_status IS NULL OR p_availability_status NOT IN ('available','limited','out_of_stock','preorder','made_to_order','unknown')
     OR p_fulfilment_modes IS NULL OR cardinality(p_fulfilment_modes) = 0
     OR NOT (p_fulfilment_modes <@ ARRAY['delivery','collection']::TEXT[])
     OR p_gift_order_supported IS NULL THEN
    RAISE EXCEPTION 'Invalid merchant listing update.' USING ERRCODE = '22023';
  END IF;

  SELECT listing_lookup.store_id INTO v_store.id FROM public.marketplace_merchant_product_listings AS listing_lookup WHERE listing_lookup.id=p_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing was not found.' USING ERRCODE = '22023'; END IF;
  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_stores WHERE id=v_store.id;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id=v_store.id FOR UPDATE;
  SELECT * INTO v_listing FROM public.marketplace_merchant_product_listings WHERE id=p_listing_id FOR UPDATE;

  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified' OR v_merchant.agreement_status <> 'signed'
     OR v_store.store_status <> 'active'
     OR v_listing.listing_status = 'archived' THEN
    RAISE EXCEPTION 'This merchant, store or listing is not eligible for updates.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_product FROM public.marketplace_products WHERE id=v_listing.product_id FOR SHARE;
  IF NOT FOUND OR v_product.product_status <> 'published'
     OR v_product.is_marketplace_eligible IS DISTINCT FROM TRUE
     OR (p_gift_order_supported AND v_product.is_gift_eligible IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'The selected product is not eligible for merchant listing.' USING ERRCODE = '22023';
  END IF;

  v_old := jsonb_build_object('retail_price_minor',v_listing.retail_price_minor,'availability_status',v_listing.availability_status,'fulfilment_modes',v_listing.fulfilment_modes,'gift_order_supported',v_listing.gift_order_supported,'listing_status',v_listing.listing_status);

  UPDATE public.marketplace_merchant_product_listings
  SET retail_price_minor=p_retail_price_minor,
      currency_code='NGN',
      availability_status=p_availability_status,
      fulfilment_modes=p_fulfilment_modes,
      gift_order_supported=p_gift_order_supported,
      listing_status='under_review',
      price_checked_at=now(),
      availability_checked_at=now(),
      valid_until=now()+interval '24 hours',
      updated_at=now()
  WHERE id=v_listing.id
  RETURNING * INTO v_listing;

  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'update','merchant_governance','merchant_product_listing',
    v_listing.id::text,TRUE,NULL,
    'Updated merchant retail price or availability; listing returned to approval review.',
    v_old,
    jsonb_build_object('retail_price_minor',v_listing.retail_price_minor,'availability_status',v_listing.availability_status,'fulfilment_modes',v_listing.fulfilment_modes,'gift_order_supported',v_listing.gift_order_supported,'listing_status',v_listing.listing_status),
    p_request_id,NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'store_id',v_store.id)
  );

  RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_marketplace_merchant_listing_atomic(
  p_admin_user_id UUID,
  p_admin_role_snapshot TEXT,
  p_listing_id UUID,
  p_decision TEXT,
  p_review_note TEXT,
  p_request_id TEXT DEFAULT NULL
)
RETURNS TABLE(listing_id UUID, listing_reference TEXT, listing_status TEXT, store_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_merchant_id UUID;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_next_status TEXT;
BEGIN
  IF p_admin_user_id IS NULL OR p_listing_id IS NULL
     OR p_admin_role_snapshot IS NULL OR length(trim(p_admin_role_snapshot)) = 0
     OR p_decision IS NULL OR p_decision NOT IN ('publish','reject','suspend','archive')
     OR (p_decision <> 'publish' AND (p_review_note IS NULL OR length(trim(p_review_note)) NOT BETWEEN 10 AND 1000)) THEN
    RAISE EXCEPTION 'Invalid merchant listing review decision.' USING ERRCODE = '22023';
  END IF;

  SELECT listing_lookup.store_id INTO v_store.id FROM public.marketplace_merchant_product_listings AS listing_lookup WHERE listing_lookup.id=p_listing_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Listing was not found.' USING ERRCODE = '22023'; END IF;
  SELECT merchant_id INTO v_merchant_id FROM public.marketplace_merchant_stores WHERE id=v_store.id;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=v_merchant_id FOR UPDATE;
  SELECT * INTO v_store FROM public.marketplace_merchant_stores WHERE id=v_store.id FOR UPDATE;
  SELECT * INTO v_listing FROM public.marketplace_merchant_product_listings WHERE id=p_listing_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Listing was not found.' USING ERRCODE = '22023'; END IF;

  IF p_decision = 'publish' THEN
    SELECT * INTO v_product FROM public.marketplace_products WHERE id=v_listing.product_id FOR SHARE;
    IF NOT FOUND OR v_merchant.merchant_status <> 'active'
       OR v_merchant.verification_status <> 'verified' OR v_merchant.agreement_status <> 'signed'
       OR v_store.store_status <> 'active'
       OR v_product.product_status <> 'published' OR v_product.is_marketplace_eligible IS DISTINCT FROM TRUE
       OR v_listing.currency_code <> 'NGN' OR v_listing.retail_price_minor <= 0
       OR v_listing.price_checked_at IS NULL OR v_listing.price_checked_at < now()-interval '24 hours'
       OR v_listing.availability_checked_at IS NULL OR v_listing.availability_checked_at < now()-interval '24 hours'
       OR v_listing.valid_until IS NULL OR v_listing.valid_until <= now()
       OR (v_listing.gift_order_supported AND v_product.is_gift_eligible IS DISTINCT FROM TRUE)
       OR v_listing.listing_status NOT IN ('under_review','published') THEN
      RAISE EXCEPTION 'Listing, price, availability, store or merchant is not eligible for publication.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'published';
  ELSIF p_decision = 'reject' THEN
    IF v_listing.listing_status <> 'under_review' THEN
      RAISE EXCEPTION 'Only a listing under review can be rejected.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'rejected';
  ELSIF p_decision = 'suspend' THEN
    IF v_listing.listing_status NOT IN ('published','under_review') THEN
      RAISE EXCEPTION 'Only a published or under-review listing can be suspended.' USING ERRCODE = '22023';
    END IF;
    v_next_status := 'suspended';
  ELSE
    IF v_listing.listing_status = 'archived' THEN
      RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,v_store.id;
      RETURN;
    END IF;
    v_next_status := 'archived';
  END IF;

  UPDATE public.marketplace_merchant_product_listings
  SET listing_status=v_next_status, updated_at=now()
  WHERE id=v_listing.id
  RETURNING * INTO v_listing;

  PERFORM public.record_admin_activity(
    p_admin_user_id,p_admin_role_snapshot,
    jsonb_build_object('scope_type','global','scope_id','*'),
    'approve','merchant_governance','merchant_product_listing',
    v_listing.id::text,TRUE,NULL,
    'Reviewed merchant product listing publication state.',
    jsonb_build_object('listing_status',CASE WHEN p_decision='publish' THEN 'under_review' ELSE 'published/under_review' END),
    jsonb_build_object('listing_status',v_listing.listing_status,'review_note',p_review_note),
    p_request_id,NULL,
    jsonb_build_object('merchant_id',v_merchant.id,'store_id',v_store.id,'decision',p_decision)
  );

  RETURN QUERY SELECT v_listing.id,v_listing.listing_reference,v_listing.listing_status,v_store.id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,TEXT,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,UUID,TEXT,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.update_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.review_marketplace_merchant_store_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.create_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,TEXT,UUID,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.update_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,BIGINT,TEXT,TEXT[],BOOLEAN,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.review_marketplace_merchant_listing_atomic(UUID,TEXT,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMENT ON TABLE public.marketplace_merchant_store_create_requests IS
'Private idempotency records for audited merchant store registration.';
COMMENT ON TABLE public.marketplace_merchant_listing_create_requests IS
'Private idempotency records for audited merchant retail listing creation.';

COMMIT;
