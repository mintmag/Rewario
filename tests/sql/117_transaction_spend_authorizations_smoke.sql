DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='transaction_spend_authorizations' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Transaction spend authorizations must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.transaction_spend_authorizations','SELECT')
    OR has_table_privilege('authenticated','public.transaction_spend_authorizations','SELECT')
    OR has_table_privilege('anon','public.transaction_spend_authorizations','INSERT')
    OR has_table_privilege('authenticated','public.transaction_spend_authorizations','INSERT') THEN
    RAISE EXCEPTION 'Client roles must not read or write transaction spend authorizations.';
  END IF;

  IF NOT has_function_privilege('service_role','public.issue_transaction_spend_authorization(uuid,text,text,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.reserve_authorized_vtu_purchase(uuid,text,text,text,text,text,bigint,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Service role is missing transaction spend authorization RPC access.';
  END IF;

  IF has_function_privilege('anon','public.issue_transaction_spend_authorization(uuid,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.issue_transaction_spend_authorization(uuid,text,text,text)','EXECUTE')
    OR has_function_privilege('anon','public.reserve_authorized_vtu_purchase(uuid,text,text,text,text,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.reserve_authorized_vtu_purchase(uuid,text,text,text,text,text,bigint,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Client roles must not execute transaction spend authorization RPCs.';
  END IF;

  IF (
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND p.proname IN ('issue_transaction_spend_authorization','reserve_authorized_vtu_purchase')
      AND p.prosecdef
      AND 'search_path=""' = ANY(p.proconfig)
  ) <> 2 THEN
    RAISE EXCEPTION 'Transaction spend authorization RPCs must be SECURITY DEFINER with an empty search_path.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='transaction_spend_authorizations'
      AND column_name='consumed_idempotency_key'
  ) THEN
    RAISE EXCEPTION 'Transaction authorizations must retain their original idempotency key for safe replay.';
  END IF;
END;
$$;
