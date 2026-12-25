-- Migration 113: service launch status RPC is private to the service role.
DO $$
BEGIN
  IF pg_catalog.has_function_privilege('anon','public.get_service_launch_status()','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.get_service_launch_status()','EXECUTE') THEN
    RAISE EXCEPTION 'Service launch status RPC must not be directly executable by customer roles';
  END IF;

  IF NOT pg_catalog.has_function_privilege('service_role','public.get_service_launch_status()','EXECUTE') THEN
    RAISE EXCEPTION 'Service role must retain access for the public Edge Function';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'get_service_launch_status'
       AND p.prosecdef = TRUE
       AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Service launch status RPC must remain SECURITY DEFINER with an empty search_path';
  END IF;
END;
$$;
