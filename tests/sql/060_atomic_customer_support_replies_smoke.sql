-- Stage 9.5.117: customer support reply ownership and execution boundary.
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'reply_to_support_ticket_atomic'
  ) THEN
    RAISE EXCEPTION 'Atomic support reply function is missing.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon','public.reply_to_support_ticket_atomic(uuid,uuid,text)','EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated','public.reply_to_support_ticket_atomic(uuid,uuid,text)','EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role','public.reply_to_support_ticket_atomic(uuid,uuid,text)','EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Support reply RPC has unsafe execute grants.';
  END IF;

  IF pg_catalog.has_table_privilege('anon','public.support_ticket_messages','INSERT')
     OR pg_catalog.has_table_privilege('authenticated','public.support_ticket_messages','INSERT')
     OR pg_catalog.has_table_privilege('anon','public.support_ticket_events','INSERT')
     OR pg_catalog.has_table_privilege('authenticated','public.support_ticket_events','INSERT') THEN
    RAISE EXCEPTION 'Customers must not write directly to support messages or events.';
  END IF;
END;
$test$;
