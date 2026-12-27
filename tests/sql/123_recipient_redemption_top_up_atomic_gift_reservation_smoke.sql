-- Recipient top-up payment and gift-value reservation must share one atomic transaction.
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
      AND pg_catalog.pg_get_functiondef(oid) LIKE '%reserve_gift_redemption_order%'
      AND pg_catalog.pg_get_functiondef(oid) LIKE '%redemption_order_id%'
      AND pg_catalog.pg_get_functiondef(oid) LIKE '%merchant_voucher_ng%'
      AND pg_catalog.pg_get_functiondef(oid) LIKE '%recipient_top_up_minor%'
  ) THEN RAISE EXCEPTION 'Top-up reservation does not atomically create and link a merchant redemption order.'; END IF;
  IF has_function_privilege('anon','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.reserve_recipient_redemption_top_up_payment(uuid,uuid,uuid,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Atomic recipient top-up reservation RPC permissions are unsafe.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.claim_payment_checkout_initialization(uuid,uuid,integer)'::regprocedure
      AND pg_catalog.pg_get_functiondef(oid) LIKE '%redemption_top_up%'
  ) THEN RAISE EXCEPTION 'Durable checkout initialization does not recognize top-up payments.'; END IF;
  IF (SELECT checkout_enabled FROM private.gift_redemption_top_up_controls WHERE singleton=TRUE) IS DISTINCT FROM FALSE
  THEN RAISE EXCEPTION 'Recipient top-up checkout must remain disabled.'; END IF;
END;
$test$;
