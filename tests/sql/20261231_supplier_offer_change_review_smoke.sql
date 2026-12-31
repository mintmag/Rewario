-- Stage 9.5.189 supplier commercial change and Rewario review smoke test.
DO $test$
DECLARE
  v_change TEXT;
  v_offer_review TEXT;
  v_product_review TEXT;
BEGIN
  IF pg_catalog.to_regprocedure('public.submit_supplier_offer_change_atomic(uuid,uuid,uuid,jsonb,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Supplier offer change request RPC is missing.';
  END IF;
  IF pg_catalog.to_regprocedure('public.review_supplier_offer_change_atomic(uuid,uuid,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Supplier offer change review RPC is missing.';
  END IF;
  IF pg_catalog.to_regprocedure('public.review_supplier_product_offer_atomic(uuid,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Supplier offer review RPC is missing.';
  END IF;
  IF pg_catalog.to_regprocedure('public.review_supplier_product_submission_atomic(uuid,uuid,text,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Supplier product proposal review RPC is missing.';
  END IF;

  IF NOT pg_catalog.has_function_privilege('service_role','public.submit_supplier_offer_change_atomic(uuid,uuid,uuid,jsonb,uuid,text,text)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.submit_supplier_offer_change_atomic(uuid,uuid,uuid,jsonb,uuid,text,text)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.review_supplier_offer_change_atomic(uuid,uuid,text,text,text)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.review_supplier_offer_change_atomic(uuid,uuid,text,text,text)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.review_supplier_product_offer_atomic(uuid,uuid,text,text)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.review_supplier_product_offer_atomic(uuid,uuid,text,text)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.review_supplier_product_submission_atomic(uuid,uuid,text,uuid,text)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.review_supplier_product_submission_atomic(uuid,uuid,text,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Supplier commercial review RPC privileges are incorrect.';
  END IF;

  IF NOT (SELECT rowsecurity FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename='supplier_offer_change_requests') THEN
    RAISE EXCEPTION 'Supplier offer change requests must enable RLS.';
  END IF;
  IF pg_catalog.has_table_privilege('authenticated','public.supplier_offer_change_requests','SELECT')
     OR pg_catalog.has_table_privilege('anon','public.supplier_offer_change_requests','SELECT') THEN
    RAISE EXCEPTION 'Supplier offer change requests must remain private.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.submit_supplier_offer_change_atomic(uuid,uuid,uuid,jsonb,uuid,text,text)')) INTO v_change;
  SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.review_supplier_product_offer_atomic(uuid,uuid,text,text)')) INTO v_offer_review;
  SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.review_supplier_product_submission_atomic(uuid,uuid,text,uuid,text)')) INTO v_product_review;
  IF position('can_manage_prices' IN v_change)=0 OR position('can_manage_inventory' IN v_change)=0
     OR position('v_supplier.supplier_status' IN v_change)=0
     OR position('request_status IN' IN v_change)=0 THEN
    RAISE EXCEPTION 'Supplier commercial permissions or one-open-request guard are missing.';
  END IF;
  IF position('product_status<>''published''' IN v_offer_review)=0
     OR position('offer_status=''approved''' IN v_offer_review)=0 THEN
    RAISE EXCEPTION 'Supplier offer approval must require a published Rewario product.';
  END IF;
  IF position('product_status' IN v_product_review)=0 OR position('under_review' IN v_product_review)=0
     OR position('v_supplier.supplier_status' IN v_product_review)=0
     OR position('resulting_product_id' IN v_product_review)=0 THEN
    RAISE EXCEPTION 'Supplier product proposal approval must create a Rewario-controlled product awaiting publication review.';
  END IF;
END;
$test$;
