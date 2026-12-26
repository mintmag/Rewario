-- Recipient approval must be explicit, recipient-bound and payment-free.
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid='public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)'::regprocedure
      AND prosecdef=TRUE AND pg_catalog.array_to_string(proconfig,',') LIKE '%search_path=""%'
  ) THEN RAISE EXCEPTION 'Secure recipient quote decision RPC is missing.'; END IF;
  IF has_function_privilege('anon','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.decide_recipient_redemption_top_up_quote(uuid,uuid,text,text,jsonb,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Recipient quote decision RPC execution boundary is unsafe.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='private' AND table_name='gift_redemption_top_up_quotes'
      AND column_name IN ('recipient_approved_at','recipient_approved_user_id','approval_terms_snapshot','approval_terms_sha256')
    GROUP BY table_schema,table_name HAVING count(*)=4
  ) THEN RAISE EXCEPTION 'Recipient approval evidence fields are missing.'; END IF;
  IF (SELECT checkout_enabled FROM private.gift_redemption_top_up_controls WHERE singleton=TRUE) IS DISTINCT FROM FALSE
  THEN RAISE EXCEPTION 'Approval must not enable checkout.'; END IF;
END;
$test$;
