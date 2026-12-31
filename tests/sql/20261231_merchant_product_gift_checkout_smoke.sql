-- Merchant-product digital gift payment and collection-order boundary checks.
DO $$
DECLARE
  v_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public'
      AND c.relname='digital_gift_product_collection_orders'
      AND c.relrowsecurity=TRUE
  ) THEN
    RAISE EXCEPTION 'Merchant-product collection orders must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.digital_gift_product_collection_orders','SELECT')
     OR has_table_privilege('authenticated','public.digital_gift_product_collection_orders','SELECT')
     OR has_table_privilege('anon','public.digital_gift_product_collection_orders','INSERT')
     OR has_table_privilege('authenticated','public.digital_gift_product_collection_orders','INSERT')
     OR has_table_privilege('anon','public.digital_gift_product_collection_orders','UPDATE')
     OR has_table_privilege('authenticated','public.digital_gift_product_collection_orders','UPDATE') THEN
    RAISE EXCEPTION 'Merchant collection orders must not be directly exposed to client roles.';
  END IF;

  IF NOT has_table_privilege('service_role','public.digital_gift_product_collection_orders','SELECT')
     OR NOT has_table_privilege('service_role','public.digital_gift_product_collection_orders','INSERT')
     OR NOT has_table_privilege('service_role','public.digital_gift_product_collection_orders','UPDATE') THEN
    RAISE EXCEPTION 'Trusted service role is missing merchant collection order access.';
  END IF;

  IF has_function_privilege('anon','public.confirm_paystack_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.confirm_paystack_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.confirm_paystack_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE')
     OR has_function_privilege('anon','public.confirm_flutterwave_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.confirm_flutterwave_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.confirm_flutterwave_merchant_product_gift_payment(uuid,text,bigint,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Merchant-product confirmation RPCs have incorrect execution privileges.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)'::regprocedure)
    INTO v_definition;
  IF position('merchant_gift_listing_is_current' IN v_definition)=0
     OR position('merchant_product' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Merchant-product checkout must revalidate the listing before reserving payment.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('private.confirm_merchant_product_gift_payment(text,uuid,text,bigint,text,text,text)'::regprocedure)
    INTO v_definition;
  IF position('digital_gift_product_collection_orders' IN v_definition)=0
     OR position('gift_value_ledger_entries' IN v_definition)>0
     OR position('merchant_attention_required' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Merchant payment confirmation must create a collection order without issuing Credits and preserve exception handling.';
  END IF;

  IF has_function_privilege('anon','private.confirm_merchant_product_gift_payment(text,uuid,text,bigint,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','private.confirm_merchant_product_gift_payment(text,uuid,text,bigint,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Private merchant payment confirmation helper is exposed to client roles.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('public.activate_paid_gift_with_credentials(uuid,text,text,text,text,text)'::regprocedure)
    INTO v_definition;
  IF position('digital_gift_product_collection_orders' IN v_definition)=0
     OR position('rewario_credits' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Gift activation must validate either Credits issuance or a paid merchant collection order.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef('private.guard_digital_gift_route_activation()'::regprocedure)
    INTO v_definition;
  IF position('digital_gift_product_collection_orders' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Route activation trigger must require a matching merchant collection order.';
  END IF;
END;
$$;
