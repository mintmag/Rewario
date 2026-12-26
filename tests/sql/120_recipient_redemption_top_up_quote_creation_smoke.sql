-- Recipient shortfall quote creation must be private, authenticated and payment-free.
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)'::regprocedure
      AND prosecdef=TRUE
      AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) THEN RAISE EXCEPTION 'Secure recipient quote RPC is missing.'; END IF;
  IF has_function_privilege('anon','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
     OR has_function_privilege('authenticated','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.create_recipient_redemption_top_up_quote(uuid,text,uuid,text,bigint,jsonb,timestamp with time zone)','EXECUTE')
  THEN RAISE EXCEPTION 'Recipient quote RPC execution boundary is unsafe.'; END IF;
  IF (SELECT checkout_enabled FROM private.gift_redemption_top_up_controls WHERE singleton=TRUE) IS DISTINCT FROM FALSE
  THEN RAISE EXCEPTION 'Recipient top-up checkout must remain disabled.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='private' AND table_name='gift_redemption_top_up_quotes' AND column_name='recipient_user_id')
  THEN RAISE EXCEPTION 'Authenticated recipient identity binding is missing.'; END IF;
END;
$test$;
