BEGIN;

DO $$
DECLARE
  v_table TEXT;
  v_function TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'marketplace_merchant_store_create_requests',
    'marketplace_merchant_listing_create_requests'
  ] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'Missing Stage 9.5.128 table: %', v_table;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      WHERE c.oid=to_regclass('public.' || v_table) AND c.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS is not enabled on %', v_table;
    END IF;
    IF has_table_privilege('anon','public.' || v_table,'SELECT,INSERT,UPDATE,DELETE')
       OR has_table_privilege('authenticated','public.' || v_table,'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Client roles can access private request table %', v_table;
    END IF;
  END LOOP;

  IF has_table_privilege('service_role','public.marketplace_merchant_stores','INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role','public.marketplace_merchant_product_listings','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Direct service-role writes must remain revoked for store/listing governance.';
  END IF;

  FOREACH v_function IN ARRAY ARRAY[
    'create_marketplace_merchant_store_atomic(uuid,text,uuid,text,uuid,text,text,text,text,uuid,text,text,text)',
    'update_marketplace_merchant_store_atomic(uuid,text,uuid,text,text,text,uuid,text,text,text)',
    'review_marketplace_merchant_store_atomic(uuid,text,uuid,text,text,text)',
    'create_marketplace_merchant_listing_atomic(uuid,text,uuid,text,uuid,uuid,bigint,text,text[],boolean,text)',
    'update_marketplace_merchant_listing_atomic(uuid,text,uuid,bigint,text,text[],boolean,text)',
    'review_marketplace_merchant_listing_atomic(uuid,text,uuid,text,text,text)'
  ] LOOP
    IF to_regprocedure('public.' || v_function) IS NULL THEN
      RAISE EXCEPTION 'Missing atomic governance RPC: %', v_function;
    END IF;
    IF NOT has_function_privilege('service_role','public.' || v_function,'EXECUTE') THEN
      RAISE EXCEPTION 'service_role cannot execute RPC %', v_function;
    END IF;
    IF has_function_privilege('anon','public.' || v_function,'EXECUTE')
       OR has_function_privilege('authenticated','public.' || v_function,'EXECUTE') THEN
      RAISE EXCEPTION 'Client role can execute privileged RPC %', v_function;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid=to_regprocedure('public.' || v_function)
        AND p.prosecdef
        AND coalesce(array_to_string(p.proconfig,','),'') LIKE '%search_path=%'
    ) THEN
      RAISE EXCEPTION 'RPC must be SECURITY DEFINER with fixed search_path: %', v_function;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='manage_marketplace_stores')
     OR NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='approve_marketplace_stores')
     OR NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='manage_marketplace_listings')
     OR NOT EXISTS (SELECT 1 FROM public.permissions WHERE permission_key='approve_marketplace_listings') THEN
    RAISE EXCEPTION 'Stage 9.5.128 role permissions are incomplete.';
  END IF;

  RAISE NOTICE 'Stage 9.5.128 store/listing governance schema and privilege checks passed.';
END;
$$;

ROLLBACK;
