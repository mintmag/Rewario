-- Stage 9.5.186 supplier dispatch boundary smoke test.
DO $test$
DECLARE
  v_definition TEXT;
BEGIN
  IF pg_catalog.to_regprocedure(
    'public.dispatch_supplier_procurement_order_atomic(uuid,uuid,uuid,timestamp with time zone,uuid,text,text,text,timestamp with time zone,text,text)'
  ) IS NULL THEN
    RAISE EXCEPTION 'Supplier dispatch atomic RPC is missing.';
  END IF;

  IF NOT pg_catalog.has_function_privilege(
    'service_role',
    'public.dispatch_supplier_procurement_order_atomic(uuid,uuid,uuid,timestamp with time zone,uuid,text,text,text,timestamp with time zone,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Only the service role should execute the dispatch RPC.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'authenticated',
    'public.dispatch_supplier_procurement_order_atomic(uuid,uuid,uuid,timestamp with time zone,uuid,text,text,text,timestamp with time zone,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Authenticated clients must not execute the dispatch RPC directly.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_supplier_shipments'
      AND column_name='supplier_tracking_reference'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_supplier_shipments'
      AND column_name='estimated_arrival_at'
  ) THEN
    RAISE EXCEPTION 'Supplier shipment tracking fields are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='supplier_members'
      AND column_name='can_manage_inventory'
  ) THEN
    RAISE EXCEPTION 'Supplier inventory capability field is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_tables
    WHERE schemaname='public' AND tablename='supplier_procurement_dispatch_requests'
  ) THEN
    RAISE EXCEPTION 'Supplier dispatch idempotency records are missing.';
  END IF;

  IF pg_catalog.has_table_privilege('authenticated','public.supplier_procurement_dispatch_requests','SELECT')
     OR pg_catalog.has_table_privilege('anon','public.supplier_procurement_dispatch_requests','SELECT') THEN
    RAISE EXCEPTION 'Supplier dispatch idempotency records must remain private.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    pg_catalog.to_regprocedure(
      'public.dispatch_supplier_procurement_order_atomic(uuid,uuid,uuid,timestamp with time zone,uuid,text,text,text,timestamp with time zone,text,text)'
    )
  ) INTO v_definition;

  IF position('membership_status=''active''' IN v_definition)=0
     OR position('verification_status' IN v_definition)=0
     OR position('agreement_status' IN v_definition)=0
     OR position('p_expected_updated_at' IN v_definition)=0
     OR position('quantity_acknowledged>quantity_shipped' IN v_definition)=0
     OR position('supplier_activity_events' IN v_definition)=0
     OR position('supplier_procurement_dispatch_requests' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Supplier dispatch tenant, eligibility, concurrency, quantity or audit guards are missing.';
  END IF;
END;
$test$;
