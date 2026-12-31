-- Stage 9.5.194 SLA clock-mode administration security contract.
DO $$
DECLARE
  v_signature TEXT := 'public.admin_support_sla_policy_save_with_clock_atomic(uuid,uuid,text,uuid,text,text,text,text,text,text,text,integer,integer,boolean,text,text)';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND p.proname='admin_support_sla_policy_save_with_clock_atomic'
      AND p.prosecdef=TRUE
      AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
  ) THEN
    RAISE EXCEPTION 'Clock-mode policy RPC must be SECURITY DEFINER with empty search_path.';
  END IF;

  IF pg_catalog.has_function_privilege('anon',v_signature,'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated',v_signature,'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role',v_signature,'EXECUTE') THEN
    RAISE EXCEPTION 'Clock-mode policy RPC execution privileges are incorrect.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='support_sla_policies'
      AND column_name='sla_clock_mode'
  ) THEN
    RAISE EXCEPTION 'SLA policy clock-mode column is missing.';
  END IF;
END $$;
