DO $$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count
  FROM information_schema.tables
  WHERE table_schema = 'public'
    AND table_name IN ('transaction_pin_credentials','transaction_pin_security_events');
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Transaction PIN tables are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transaction_pin_credentials'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Transaction PIN credentials must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.transaction_pin_credentials','SELECT')
    OR has_table_privilege('authenticated','public.transaction_pin_credentials','SELECT')
    OR has_table_privilege('anon','public.transaction_pin_security_events','SELECT')
    OR has_table_privilege('authenticated','public.transaction_pin_security_events','SELECT') THEN
    RAISE EXCEPTION 'Client roles must not read transaction PIN credential or security tables.';
  END IF;

  IF NOT has_function_privilege('service_role','public.begin_transaction_pin_verification(uuid)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.finish_transaction_pin_verification(uuid,boolean)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.save_transaction_pin(uuid,text,text,integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Service role is missing required transaction PIN RPC access.';
  END IF;

  IF has_function_privilege('anon','public.begin_transaction_pin_verification(uuid)','EXECUTE')
    OR has_function_privilege('authenticated','public.begin_transaction_pin_verification(uuid)','EXECUTE')
    OR has_function_privilege('anon','public.finish_transaction_pin_verification(uuid,boolean)','EXECUTE')
    OR has_function_privilege('authenticated','public.finish_transaction_pin_verification(uuid,boolean)','EXECUTE')
    OR has_function_privilege('anon','public.save_transaction_pin(uuid,text,text,integer,integer)','EXECUTE')
    OR has_function_privilege('authenticated','public.save_transaction_pin(uuid,text,text,integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Client roles must not execute transaction PIN RPCs.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'save_transaction_pin'
      AND p.prosecdef
      AND 'search_path=""' = ANY (p.proconfig)
  ) THEN
    RAISE EXCEPTION 'Transaction PIN save RPC must be SECURITY DEFINER with an empty search_path.';
  END IF;

  IF (
    SELECT count(*) FROM pg_constraint
    WHERE conrelid IN (
      'public.transaction_pin_credentials'::regclass,
      'public.transaction_pin_security_events'::regclass
    )
    AND confrelid = 'auth.users'::regclass
    AND confdeltype = 'c'
  ) <> 2 THEN
    RAISE EXCEPTION 'Transaction PIN records must be removed when their owning account is deleted.';
  END IF;
END;
$$;
