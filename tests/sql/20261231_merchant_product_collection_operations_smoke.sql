-- Merchant collection operations and one-time recipient pass security.
DO $$
DECLARE
  v_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gift_product_collection_order_events'
      AND c.relrowsecurity=TRUE
  ) THEN
    RAISE EXCEPTION 'Merchant collection order events must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.digital_gift_product_collection_order_events','SELECT')
     OR has_table_privilege('authenticated','public.digital_gift_product_collection_order_events','SELECT')
     OR has_table_privilege('anon','public.digital_gift_product_collection_order_events','INSERT')
     OR has_table_privilege('authenticated','public.digital_gift_product_collection_order_events','INSERT') THEN
    RAISE EXCEPTION 'Merchant collection order events must not be exposed to client roles.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gift_product_collection_orders'
      AND column_name='collection_pass_hash'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gift_product_collection_orders'
      AND column_name='collection_pass_expires_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gift_product_collection_orders'
      AND column_name='collection_pass_used_at'
  ) THEN
    RAISE EXCEPTION 'Collection order must store only a hashed, expiring and single-use pass.';
  END IF;

  IF has_function_privilege('anon','public.issue_digital_gift_collection_pass_atomic(uuid,text,text,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.issue_digital_gift_collection_pass_atomic(uuid,text,text,timestamp with time zone)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.issue_digital_gift_collection_pass_atomic(uuid,text,text,timestamp with time zone)','EXECUTE') THEN
    RAISE EXCEPTION 'Recipient collection pass issue RPC privileges are incorrect.';
  END IF;

  IF has_function_privilege('anon','public.merchant_transition_digital_gift_collection_order(uuid,uuid,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.merchant_transition_digital_gift_collection_order(uuid,uuid,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.merchant_transition_digital_gift_collection_order(uuid,uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Merchant collection transition RPC privileges are incorrect.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.issue_digital_gift_collection_pass_atomic(uuid,text,text,timestamp with time zone)'::regprocedure)
    INTO v_definition;
  IF position('gift_access_sessions' IN v_definition)=0
     OR position('session_scope = ''reveal''' IN v_definition)=0
     OR position('ready_for_collection' IN v_definition)=0
     OR position('collection_pass_hash' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Collection pass must require a live reveal session and a ready order.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.merchant_transition_digital_gift_collection_order(uuid,uuid,text,text,text)'::regprocedure)
    INTO v_definition;
  IF position('marketplace_merchant_memberships' IN v_definition)=0
     OR position('merchant_owner' IN v_definition)=0
     OR position('payment_transactions' IN v_definition)=0
     OR position('collection_pass_expires_at' IN v_definition)=0
     OR position('collection_pass_used_at' IN v_definition)=0
     OR position('status = ''redeemed''' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Merchant actions must enforce tenant roles, paid orders, one-time codes and completion.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'
      AND c.relname='digital_gift_product_collection_order_events'
      AND t.tgname='digital_gift_collection_order_events_immutable'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Merchant collection event history must be append-only.';
  END IF;
END;
$$;
