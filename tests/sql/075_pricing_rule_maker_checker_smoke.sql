DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'pricing_rule_change_requests'
      AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'pricing_rule_change_requests must have RLS enabled';
  END IF;

  IF has_table_privilege('anon','public.pricing_rule_change_requests','SELECT')
     OR has_table_privilege('authenticated','public.pricing_rule_change_requests','SELECT')
     OR has_table_privilege('anon','public.pricing_rule_change_requests','INSERT')
     OR has_table_privilege('authenticated','public.pricing_rule_change_requests','INSERT') THEN
    RAISE EXCEPTION 'pricing change requests must not be directly accessible by API roles';
  END IF;

  IF NOT has_table_privilege('service_role','public.pricing_rule_change_requests','SELECT')
     OR NOT has_table_privilege('service_role','public.pricing_rule_change_requests','INSERT')
     OR NOT has_table_privilege('service_role','public.pricing_rule_change_requests','UPDATE') THEN
    RAISE EXCEPTION 'service role must have the expected request-table privileges';
  END IF;

  IF has_function_privilege('anon','public.submit_pricing_rule_change(uuid,jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.submit_pricing_rule_change(uuid,jsonb)','EXECUTE')
     OR has_function_privilege('anon','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'pricing governance RPCs must not be executable by client roles';
  END IF;

  IF NOT has_function_privilege('service_role','public.submit_pricing_rule_change(uuid,jsonb)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.decide_pricing_rule_change(uuid,uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'service role must execute the pricing governance RPCs';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_rule_change_separation')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pricing_rule_change_review_pair') THEN
    RAISE EXCEPTION 'maker-checker database constraints are missing';
  END IF;
END;
$$;

SELECT
  'pricing_rule_maker_checker_security_ok' AS smoke_test,
  true AS passed;
