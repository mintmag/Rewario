-- Stage 9.5.187: merchant Rewario Credits voucher redemption security boundaries.
DO $test$
DECLARE v_def TEXT;
BEGIN
 IF pg_catalog.to_regclass('public.merchant_gift_credit_redemption_orders') IS NULL THEN
  RAISE EXCEPTION 'Merchant Credits redemption order table is missing.';
 END IF;
 IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.merchant_gift_credit_redemption_orders'::regclass) THEN
  RAISE EXCEPTION 'Merchant Credits redemption orders must have RLS enabled.';
 END IF;
 IF pg_catalog.has_table_privilege('anon','public.merchant_gift_credit_redemption_orders','SELECT')
    OR pg_catalog.has_table_privilege('authenticated','public.merchant_gift_credit_redemption_orders','SELECT') THEN
  RAISE EXCEPTION 'Merchant Credits redemption orders must not be directly exposed to clients.';
 END IF;
 IF NOT pg_catalog.has_table_privilege('service_role','public.merchant_gift_credit_redemption_orders','SELECT') THEN
  RAISE EXCEPTION 'Service role must be able to serve the authenticated tenant-scoped endpoint.';
 END IF;
 IF pg_catalog.to_regprocedure('public.create_merchant_gift_credit_redemption_atomic(uuid,text,uuid,uuid,bigint,text)') IS NULL
    OR pg_catalog.to_regprocedure('public.merchant_transition_gift_credit_redemption_atomic(uuid,uuid,uuid,text,text,text)') IS NULL
    OR pg_catalog.to_regprocedure('public.issue_merchant_gift_credit_collection_pass_atomic(uuid,uuid,text,text,timestamp with time zone)') IS NULL THEN
  RAISE EXCEPTION 'A merchant Credits redemption RPC is missing.';
 END IF;
 IF NOT pg_catalog.has_function_privilege('service_role','public.create_merchant_gift_credit_redemption_atomic(uuid,text,uuid,uuid,bigint,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated','public.create_merchant_gift_credit_redemption_atomic(uuid,text,uuid,uuid,bigint,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('anon','public.create_merchant_gift_credit_redemption_atomic(uuid,text,uuid,uuid,bigint,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Merchant Credits reservation RPC must be service-role-only.';
 END IF;
 IF NOT pg_catalog.has_function_privilege('service_role','public.merchant_transition_gift_credit_redemption_atomic(uuid,uuid,uuid,text,text,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated','public.merchant_transition_gift_credit_redemption_atomic(uuid,uuid,uuid,text,text,text)','EXECUTE')
    OR pg_catalog.has_function_privilege('anon','public.merchant_transition_gift_credit_redemption_atomic(uuid,uuid,uuid,text,text,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Merchant Credits transition RPC must be service-role-only.';
 END IF;
 IF NOT pg_catalog.has_function_privilege('service_role','public.issue_merchant_gift_credit_collection_pass_atomic(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated','public.issue_merchant_gift_credit_collection_pass_atomic(uuid,uuid,text,text,timestamp with time zone)','EXECUTE')
    OR pg_catalog.has_function_privilege('anon','public.issue_merchant_gift_credit_collection_pass_atomic(uuid,uuid,text,text,timestamp with time zone)','EXECUTE') THEN
  RAISE EXCEPTION 'Recipient collection-pass RPC must be service-role-only.';
 END IF;
 SELECT pg_catalog.pg_get_functiondef('public.create_merchant_gift_credit_redemption_atomic(uuid,text,uuid,uuid,bigint,text)'::regprocedure) INTO v_def;
 IF position('p_recipient_city_id' IN v_def)=0 OR position('state.country_id' IN v_def)=0 THEN RAISE EXCEPTION 'Recipient collection city must be bound to the gift country.'; END IF;
 SELECT pg_catalog.pg_get_functiondef('public.merchant_transition_gift_credit_redemption_atomic(uuid,uuid,uuid,text,text,text)'::regprocedure) INTO v_def;
 IF position('release_gift_redemption_order' IN v_def)=0 OR position('fulfill_gift_redemption_order' IN v_def)=0
    OR position('membership_status' IN v_def)=0 OR position('collection_pass_expires_at' IN v_def)=0 THEN
  RAISE EXCEPTION 'Merchant decline, collection, tenant or expiry checks are missing.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gift_redemption_options WHERE option_code='merchant_voucher_ng' AND is_enabled=TRUE) THEN
  RAISE EXCEPTION 'Merchant Credits voucher redemption option must be enabled.';
 END IF;
END;
$test$;
