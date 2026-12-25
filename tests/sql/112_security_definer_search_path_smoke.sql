-- Migration 112: all public SECURITY DEFINER functions use an empty search_path.
DO $$
DECLARE
  v_unpinned_count INTEGER;
  v_public_callable_count INTEGER;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_unpinned_count
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosecdef = TRUE
     AND COALESCE(pg_catalog.array_to_string(p.proconfig, ','), '') NOT LIKE '%search_path=""%';

  IF v_unpinned_count <> 0 THEN
    RAISE EXCEPTION 'Found % public SECURITY DEFINER functions without an empty pinned search_path', v_unpinned_count;
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_public_callable_count
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosecdef = TRUE
     AND (pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE'))
     AND p.proname <> 'get_service_launch_status';

  IF v_public_callable_count <> 0 THEN
    RAISE EXCEPTION 'Unexpected customer-executable SECURITY DEFINER functions: %', v_public_callable_count;
  END IF;

  IF pg_catalog.has_function_privilege('anon', 'public.get_service_launch_status()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.get_service_launch_status()', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.get_service_launch_status()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Service launch status RPC must be service-role-only after migration 113';
  END IF;
END;
$$;
