-- Migration 106: private Rewards catalogue access boundary.
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class
          WHERE oid = 'public.reward_catalogue_items'::regclass) THEN
    RAISE EXCEPTION 'Rewards catalogue RLS must remain enabled.';
  END IF;

  IF has_table_privilege('anon', 'public.reward_catalogue_items', 'SELECT')
     OR has_table_privilege('authenticated', 'public.reward_catalogue_items', 'SELECT')
     OR has_table_privilege('PUBLIC', 'public.reward_catalogue_items', 'SELECT') THEN
    RAISE EXCEPTION 'Rewards catalogue is directly readable by client roles.';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.reward_catalogue_items', 'SELECT') THEN
    RAISE EXCEPTION 'Trusted Rewards catalogue endpoint has lost service-role SELECT access.';
  END IF;
END;
$$;
