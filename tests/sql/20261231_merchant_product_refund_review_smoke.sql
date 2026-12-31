-- Merchant product refund request and Super Admin review boundaries.
DO $$
DECLARE v_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gift_product_refund_requests'
      AND c.relrowsecurity=TRUE
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gift_product_refund_events'
      AND c.relrowsecurity=TRUE
  ) THEN
    RAISE EXCEPTION 'Refund request and event tables must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.digital_gift_product_refund_requests','SELECT')
     OR has_table_privilege('authenticated','public.digital_gift_product_refund_requests','SELECT')
     OR has_table_privilege('anon','public.digital_gift_product_refund_events','SELECT')
     OR has_table_privilege('authenticated','public.digital_gift_product_refund_events','SELECT') THEN
    RAISE EXCEPTION 'Refund financial records must not be exposed to client roles.';
  END IF;

  IF NOT has_table_privilege('service_role','public.digital_gift_product_refund_requests','SELECT')
     OR NOT has_table_privilege('service_role','public.digital_gift_product_refund_requests','UPDATE')
     OR NOT has_table_privilege('service_role','public.digital_gift_product_refund_events','INSERT') THEN
    RAISE EXCEPTION 'Trusted refund service access is incomplete.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('private.create_digital_gift_product_refund_request_on_decline()'::regprocedure)
    INTO v_definition;
  IF position('supports_refunds' IN v_definition)=0
     OR position('manual_review' IN v_definition)=0
     OR position('RWREF-' IN v_definition)=0
     OR position('digital_gift_product_refund_requests' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Merchant decline must create a provider-capability-aware refund request.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'
      AND c.relname='digital_gift_product_collection_order_events'
      AND t.tgname='create_digital_gift_product_refund_request_on_decline'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Merchant decline must atomically create its refund request.';
  END IF;

  IF has_function_privilege('anon','public.admin_transition_digital_gift_product_refund(uuid,uuid,text,text,text,bigint)','EXECUTE')
     OR has_function_privilege('authenticated','public.admin_transition_digital_gift_product_refund(uuid,uuid,text,text,text,bigint)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.admin_transition_digital_gift_product_refund(uuid,uuid,text,text,text,bigint)','EXECUTE') THEN
    RAISE EXCEPTION 'Admin refund transition RPC must be service-role-only.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.admin_transition_digital_gift_product_refund(uuid,uuid,text,text,text,bigint)'::regprocedure)
    INTO v_definition;
  IF position('refunded_amount_minor' IN v_definition)=0
     OR position('status=''refunded''' IN v_definition)=0
     OR position('external_refund_reference' IN v_definition)=0
     OR position('confirmed_amount_minor' IN v_definition)=0
     OR position('digital_gift_product_refund_events' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Refund completion must reconcile payment, gift, order and immutable evidence.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)'::regprocedure)
    INTO v_definition;
  IF position('refunded' IN v_definition)=0 THEN
    RAISE EXCEPTION 'A refunded recipient gift must remain revealable for refund-status visibility.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gift_product_refund_events'
      AND t.tgname='digital_gift_product_refund_events_immutable' AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Refund review history must be append-only.';
  END IF;
END;
$$;
