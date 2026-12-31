DO $$
DECLARE
  v_user UUID := gen_random_uuid();
  v_catalog_user UUID := gen_random_uuid();
  v_merchant UUID := gen_random_uuid();
  v_membership UUID := gen_random_uuid();
  v_catalog_membership UUID := gen_random_uuid();
  v_country UUID;
  v_state UUID;
  v_city UUID;
  v_category UUID;
  v_product UUID;
  v_store UUID;
  v_store_replay UUID;
  v_listing UUID;
  v_listing_replay UUID;
  v_store_status TEXT;
  v_listing_status TEXT;
  v_created BOOLEAN;
  v_updated_at TIMESTAMPTZ;
  v_count INTEGER;
  v_name TEXT;
  v_signature TEXT;
BEGIN
  IF to_regclass('public.marketplace_merchant_portal_submission_requests') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.marketplace_merchant_portal_submission_requests'::regclass) THEN
    RAISE EXCEPTION 'Merchant portal submission request table is missing or RLS is disabled';
  END IF;
  IF has_table_privilege('anon','public.marketplace_merchant_portal_submission_requests','SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated','public.marketplace_merchant_portal_submission_requests','SELECT,INSERT,UPDATE,DELETE')
     OR NOT has_table_privilege('service_role','public.marketplace_merchant_portal_submission_requests','SELECT')
     OR has_table_privilege('service_role','public.marketplace_merchant_portal_submission_requests','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Merchant portal submission request table grants are too broad';
  END IF;
  IF has_table_privilege('service_role','public.marketplace_merchant_stores','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.marketplace_merchant_product_listings','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Merchant portal must not restore direct service-role writes to store/listing tables';
  END IF;

  FOREACH v_signature IN ARRAY ARRAY[
    'public.submit_marketplace_merchant_store_atomic(uuid,uuid,uuid,text,text,text,text,text,uuid,text,text,text)',
    'public.update_marketplace_merchant_store_by_member_atomic(uuid,uuid,uuid,text,text,text,uuid,text,text,timestamp with time zone,text)',
    'public.submit_marketplace_merchant_listing_atomic(uuid,uuid,uuid,text,uuid,uuid,bigint,text,text[],boolean,text)',
    'public.update_marketplace_merchant_listing_by_member_atomic(uuid,uuid,uuid,bigint,text,text[],boolean,timestamp with time zone,text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NULL
       OR NOT has_function_privilege('service_role',v_signature,'EXECUTE')
       OR has_function_privilege('anon',v_signature,'EXECUTE')
       OR has_function_privilege('authenticated',v_signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Merchant portal submission RPC privileges failed: %',v_signature;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure(v_signature)
        AND p.prosecdef
        AND array_to_string(p.proconfig,',') LIKE '%search_path=""%'
    ) THEN
      RAISE EXCEPTION 'Merchant portal submission RPC must use SECURITY DEFINER and empty search_path: %',v_signature;
    END IF;
  END LOOP;

  INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at)
  VALUES
    (v_user,'authenticated','authenticated','portal-submit-'||v_user::text||'@example.invalid','not-a-login',now()),
    (v_catalog_user,'authenticated','authenticated','portal-catalog-'||v_catalog_user::text||'@example.invalid','not-a-login',now());

  INSERT INTO public.marketplace_merchants(
    id,merchant_reference,legal_business_name,public_display_name,
    verification_status,agreement_status,merchant_status
  ) VALUES (
    v_merchant,'SUBMIT-'||upper(substr(replace(v_merchant::text,'-',''),1,12)),
    'Portal Submission Smoke Limited','Portal Submission Smoke','verified','signed','active'
  );

  INSERT INTO public.marketplace_merchant_memberships(
    id,merchant_id,user_id,member_email,member_role,membership_status
  ) VALUES
    (v_membership,v_merchant,v_user,'portal-submit-'||v_user::text||'@example.invalid','merchant_owner','active'),
    (v_catalog_membership,v_merchant,v_catalog_user,'portal-catalog-'||v_catalog_user::text||'@example.invalid','catalog_manager','active');

  SELECT id INTO v_country FROM public.countries WHERE iso2='NG' AND is_active=TRUE;
  SELECT id INTO v_state FROM public.states WHERE country_id=v_country AND is_active=TRUE ORDER BY code LIMIT 1;
  INSERT INTO public.cities(state_id,name,slug,is_active)
  VALUES (v_state,'Portal Submission Smoke '||substr(v_merchant::text,1,8),'portal-submission-'||replace(v_merchant::text,'-',''),TRUE)
  RETURNING id INTO v_city;

  INSERT INTO public.marketplace_categories(category_name,category_slug,is_active)
  VALUES ('Portal Submission Smoke '||substr(v_merchant::text,1,8),'portal-submission-'||replace(v_merchant::text,'-',''),TRUE)
  RETURNING id INTO v_category;

  INSERT INTO public.marketplace_products(
    product_reference,category_id,product_name,product_slug,product_type,
    is_gift_eligible,is_marketplace_eligible,product_status
  ) VALUES (
    'PORTAL-SUBMIT-'||upper(substr(replace(v_merchant::text,'-',''),1,12)),
    v_category,'Portal Submission Smoke Product','portal-submission-'||replace(v_merchant::text,'-',''),
    'physical',TRUE,TRUE,'published'
  ) RETURNING id INTO v_product;

  SELECT store_id,store_status,created INTO v_store,v_store_status,v_created
  FROM public.submit_marketplace_merchant_store_atomic(
    v_user,v_membership,gen_random_uuid(),repeat('a',64),'PORTAL-SMOKE-01',
    'Portal Smoke Store','1 Test Market Road',NULL,v_city,NULL,NULL,'portal-submit-store'
  );

  IF v_created IS DISTINCT FROM TRUE OR v_store_status<>'pending' THEN
    RAISE EXCEPTION 'Merchant store submission must create a pending store';
  END IF;

  -- Same idempotency key and payload return the original store, not a duplicate.
  SELECT store_id,created INTO v_store_replay,v_created
  FROM public.submit_marketplace_merchant_store_atomic(
    v_user,v_membership,(SELECT idempotency_key FROM public.marketplace_merchant_portal_submission_requests WHERE target_id=v_store),
    repeat('a',64),'PORTAL-SMOKE-01','Portal Smoke Store','1 Test Market Road',NULL,v_city,NULL,NULL,'portal-submit-store-replay'
  );
  IF v_store_replay<>v_store OR v_created IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Merchant store submission retry must return the original store';
  END IF;

  -- A catalog manager cannot create or update merchant store locations.
  BEGIN
    PERFORM * FROM public.submit_marketplace_merchant_store_atomic(
      v_catalog_user,v_catalog_membership,gen_random_uuid(),repeat('c',64),'PORTAL-SMOKE-02',
      'Forbidden Store','2 Test Market Road',NULL,v_city,NULL,NULL,'portal-submit-store-deny'
    );
    RAISE EXCEPTION 'Catalog manager must not be able to submit a store';
  EXCEPTION WHEN SQLSTATE '42501' THEN NULL;
  END;

  -- Simulate Rewario's separate store approval in this disposable smoke database.
  UPDATE public.marketplace_merchant_stores SET store_status='active' WHERE id=v_store;

  SELECT listing_id,listing_status,created INTO v_listing,v_listing_status,v_created
  FROM public.submit_marketplace_merchant_listing_atomic(
    v_user,v_membership,gen_random_uuid(),repeat('b',64),v_store,v_product,
    75000,'available',ARRAY['delivery']::TEXT[],TRUE,'portal-submit-listing'
  );
  IF v_created IS DISTINCT FROM TRUE OR v_listing_status<>'under_review' THEN
    RAISE EXCEPTION 'Merchant listing submission must enter under_review';
  END IF;

  SELECT listing_id,created INTO v_listing_replay,v_created
  FROM public.submit_marketplace_merchant_listing_atomic(
    v_user,v_membership,(SELECT idempotency_key FROM public.marketplace_merchant_portal_submission_requests WHERE target_id=v_listing),
    repeat('b',64),v_store,v_product,75000,'available',ARRAY['delivery']::TEXT[],TRUE,'portal-submit-listing-replay'
  );
  IF v_listing_replay<>v_listing OR v_created IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Merchant listing submission retry must return the original listing';
  END IF;

  SELECT updated_at INTO v_updated_at FROM public.marketplace_merchant_product_listings WHERE id=v_listing;
  SELECT listing_status INTO v_listing_status
  FROM public.update_marketplace_merchant_listing_by_member_atomic(
    v_user,v_membership,v_listing,80000,'limited',ARRAY['delivery','collection']::TEXT[],TRUE,
    v_updated_at,'portal-update-listing'
  );
  IF v_listing_status<>'under_review'
     OR (SELECT retail_price_minor FROM public.marketplace_merchant_product_listings WHERE id=v_listing)<>80000 THEN
    RAISE EXCEPTION 'Merchant listing update must apply changes and return to review';
  END IF;

  SELECT updated_at INTO v_updated_at FROM public.marketplace_merchant_stores WHERE id=v_store;
  SELECT store_status INTO v_store_status
  FROM public.update_marketplace_merchant_store_by_member_atomic(
    v_user,v_membership,v_store,'Portal Smoke Store Updated','3 Test Market Road',NULL,
    v_city,NULL,NULL,v_updated_at,'portal-update-store'
  );
  IF v_store_status<>'pending'
     OR (SELECT listing_status FROM public.marketplace_merchant_product_listings WHERE id=v_listing)<>'under_review' THEN
    RAISE EXCEPTION 'Merchant store update must return the store to review and keep listings unpublished';
  END IF;

  SELECT count(*) INTO v_count FROM public.marketplace_merchant_activity_events
  WHERE merchant_id=v_merchant AND event_type IN ('store_submitted','listing_submitted','listing_updated','store_updated');
  IF v_count<>4 THEN
    RAISE EXCEPTION 'Expected four audited merchant self-service submissions, found %',v_count;
  END IF;
END;
$$;
