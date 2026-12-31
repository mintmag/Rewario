-- Route-aware digital gift quote/draft schema and privilege smoke test.
DO $$
DECLARE
  v_definition TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gift_composition_quotes' AND column_name='quote_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='digital_gift_composition_quotes' AND column_name='gift_id'
  ) THEN
    RAISE EXCEPTION 'Digital gift quote consumption columns are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gift_compositions' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'Digital gift compositions must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.digital_gift_compositions','SELECT')
     OR has_table_privilege('authenticated','public.digital_gift_compositions','SELECT')
     OR has_table_privilege('anon','public.digital_gift_compositions','INSERT')
     OR has_table_privilege('authenticated','public.digital_gift_compositions','INSERT') THEN
    RAISE EXCEPTION 'Untrusted API roles must not read or insert private gift compositions.';
  END IF;

  IF NOT has_table_privilege('service_role','public.digital_gift_compositions','SELECT')
     OR NOT has_table_privilege('service_role','public.digital_gift_compositions','INSERT') THEN
    RAISE EXCEPTION 'service_role must have the required composition access.';
  END IF;

  IF has_function_privilege('anon',
       'public.create_digital_gift_draft_from_quote(text,uuid,text,text,text,text,text,text,text,text,text,text,text,text,timestamp with time zone,uuid,integer,jsonb,jsonb)',
       'EXECUTE')
     OR has_function_privilege('authenticated',
       'public.create_digital_gift_draft_from_quote(text,uuid,text,text,text,text,text,text,text,text,text,text,text,text,timestamp with time zone,uuid,integer,jsonb,jsonb)',
       'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.create_digital_gift_draft_from_quote(text,uuid,text,text,text,text,text,text,text,text,text,text,text,text,timestamp with time zone,uuid,integer,jsonb,jsonb)',
       'EXECUTE') THEN
    RAISE EXCEPTION 'Quote-to-draft RPC execution privileges are incorrect.';
  END IF;

  SELECT pg_get_functiondef('public.create_digital_gift_draft_from_quote(text,uuid,text,text,text,text,text,text,text,text,text,text,text,text,timestamp with time zone,uuid,integer,jsonb,jsonb)'::regprocedure)
    INTO v_definition;
  IF position('FOR UPDATE' IN v_definition)=0
     OR position('FOR SHARE' IN v_definition)=0
     OR position('consumed_at' IN v_definition)=0
     OR position('marketplace_product' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Quote consumption must lock and revalidate route data in one transaction.';
  END IF;

  SELECT pg_get_functiondef('public.reserve_digital_gift_payment(uuid,uuid,uuid,text,text,text)'::regprocedure)
    INTO v_definition;
  IF position('digital_gift_compositions' IN v_definition)=0
     OR position('rewario_credits' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Legacy payment reservation must enforce the Credits-only route guard.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='digital_gifts'
      AND t.tgname='guard_digital_gift_route_activation' AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Non-Credits gift activation guard trigger is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname='public' AND indexname='digital_gift_composition_quotes_public_id_uidx'
  ) THEN
    RAISE EXCEPTION 'Public quote identifiers must be unique.';
  END IF;
END;
$$;
