-- Stage 9.5.116: atomic customer support intake security contract.
DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'create_support_ticket_atomic'
      AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
        'p_user_id uuid, p_category text, p_subject text, p_message text, p_related_entity_type text, p_related_entity_id uuid, p_preferred_contact_channel text'
  ) THEN
    RAISE EXCEPTION 'Atomic customer support intake function is missing.';
  END IF;

  IF pg_catalog.has_function_privilege(
    'anon','public.create_support_ticket_atomic(uuid,text,text,text,text,uuid,text)','EXECUTE'
  ) OR pg_catalog.has_function_privilege(
    'authenticated','public.create_support_ticket_atomic(uuid,text,text,text,text,uuid,text)','EXECUTE'
  ) OR NOT pg_catalog.has_function_privilege(
    'service_role','public.create_support_ticket_atomic(uuid,text,text,text,text,uuid,text)','EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Atomic support intake RPC has unsafe execute grants.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.support_tickets'::regclass
      AND conname = 'support_tickets_ticket_category_check'
  ) THEN
    RAISE EXCEPTION 'Expanded support ticket categories constraint is missing.';
  END IF;

  IF pg_catalog.has_table_privilege('anon','public.support_tickets','INSERT')
     OR pg_catalog.has_table_privilege('authenticated','public.support_tickets','INSERT')
     OR pg_catalog.has_table_privilege('anon','public.support_ticket_messages','INSERT')
     OR pg_catalog.has_table_privilege('authenticated','public.support_ticket_messages','INSERT') THEN
    RAISE EXCEPTION 'Customers must not write directly to support tables.';
  END IF;

  IF NOT (
    SELECT relrowsecurity FROM pg_catalog.pg_class
    WHERE oid = 'public.support_tickets'::regclass
  ) THEN
    RAISE EXCEPTION 'Support tickets must retain row-level security.';
  END IF;
END;
$test$;
