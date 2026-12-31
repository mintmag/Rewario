-- Stage 9.5.188 supplier catalogue submission security smoke test.
DO $test$
DECLARE
  v_offer_def TEXT;
  v_proposal_def TEXT;
BEGIN
  IF pg_catalog.to_regprocedure(
    'public.submit_supplier_catalogue_offer_atomic(uuid,uuid,uuid,uuid,text,text,text,text,bigint,bigint,integer,bigint,text,integer,timestamp with time zone,uuid,text,text)'
  ) IS NULL THEN RAISE EXCEPTION 'Supplier catalogue offer RPC is missing.'; END IF;
  IF pg_catalog.to_regprocedure(
    'public.submit_supplier_product_proposal_atomic(uuid,uuid,text,uuid,text,text,text,jsonb,text,text,text,bigint,uuid,text,text)'
  ) IS NULL THEN RAISE EXCEPTION 'Supplier new-product proposal RPC is missing.'; END IF;

  IF NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.submit_supplier_catalogue_offer_atomic(uuid,uuid,uuid,uuid,text,text,text,text,bigint,bigint,integer,bigint,text,integer,timestamp with time zone,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.submit_supplier_catalogue_offer_atomic(uuid,uuid,uuid,uuid,text,text,text,text,bigint,bigint,integer,bigint,text,integer,timestamp with time zone,uuid,text,text)',
    'EXECUTE'
  ) THEN RAISE EXCEPTION 'Supplier offer RPC execution boundary is incorrect.'; END IF;

  IF NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.submit_supplier_product_proposal_atomic(uuid,uuid,text,uuid,text,text,text,jsonb,text,text,text,bigint,uuid,text,text)',
    'EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated',
    'public.submit_supplier_product_proposal_atomic(uuid,uuid,text,uuid,text,text,text,jsonb,text,text,text,bigint,uuid,text,text)',
    'EXECUTE'
  ) THEN RAISE EXCEPTION 'Supplier product proposal RPC execution boundary is incorrect.'; END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename='supplier_catalogue_requests') THEN
    RAISE EXCEPTION 'Supplier catalogue idempotency table is missing.';
  END IF;
  IF NOT (SELECT rowsecurity FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename='supplier_catalogue_requests') THEN
    RAISE EXCEPTION 'Supplier catalogue idempotency table must enable RLS.';
  END IF;
  IF pg_catalog.has_table_privilege('authenticated','public.supplier_catalogue_requests','SELECT')
     OR pg_catalog.has_table_privilege('anon','public.supplier_catalogue_requests','SELECT') THEN
    RAISE EXCEPTION 'Supplier catalogue idempotency records must remain private.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(
    'public.submit_supplier_catalogue_offer_atomic(uuid,uuid,uuid,uuid,text,text,text,text,bigint,bigint,integer,bigint,text,integer,timestamp with time zone,uuid,text,text)'
  )) INTO v_offer_def;
  SELECT pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(
    'public.submit_supplier_product_proposal_atomic(uuid,uuid,text,uuid,text,text,text,jsonb,text,text,text,bigint,uuid,text,text)'
  )) INTO v_proposal_def;

  IF position('membership_status=''active''' IN v_offer_def)=0
     OR position('can_manage_products' IN v_offer_def)=0
     OR position('verification_status' IN v_offer_def)=0
     OR position('agreement_status' IN v_offer_def)=0
     OR position('offer_status' IN v_offer_def)=0
     OR position('supplier_product_price_history' IN v_offer_def)=0
     OR position('supplier_activity_events' IN v_offer_def)=0 THEN
    RAISE EXCEPTION 'Supplier offer tenant, approval or audit controls are missing.';
  END IF;
  IF position('membership_status=''active''' IN v_proposal_def)=0
     OR position('can_manage_products' IN v_proposal_def)=0
     OR position('verification_status' IN v_proposal_def)=0
     OR position('agreement_status' IN v_proposal_def)=0
     OR position('supplier_product_submissions' IN v_proposal_def)=0
     OR position('supplier_activity_events' IN v_proposal_def)=0 THEN
    RAISE EXCEPTION 'Supplier product proposal tenant or audit controls are missing.';
  END IF;
END;
$test$;
