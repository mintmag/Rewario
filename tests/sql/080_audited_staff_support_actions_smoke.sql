-- Stage 9.5.186: staff support action access and audit smoke.
-- Read-only catalogue verification; no support cases are changed.
DO $$
DECLARE
  v_table OID;
  v_rpc REGPROCEDURE;
BEGIN
  SELECT oid INTO v_table FROM pg_catalog.pg_class
   WHERE oid='public.support_ticket_action_requests'::regclass;
  IF v_table IS NULL THEN RAISE EXCEPTION 'Support action request table is missing'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid=v_table) THEN
    RAISE EXCEPTION 'Support action idempotency table must have RLS enabled';
  END IF;
  IF has_table_privilege('anon',v_table,'SELECT')
     OR has_table_privilege('authenticated',v_table,'SELECT')
     OR has_table_privilege('service_role',v_table,'INSERT')
     OR has_table_privilege('service_role',v_table,'UPDATE')
     OR has_table_privilege('service_role',v_table,'DELETE') THEN
    RAISE EXCEPTION 'Support action idempotency records must remain private and immutable';
  END IF;
  v_rpc:='public.admin_support_ticket_action_atomic(uuid,uuid,timestamp with time zone,uuid,text,text,text,text,text,text)'::regprocedure;
  IF NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid=v_rpc) THEN
    RAISE EXCEPTION 'Support action RPC must be SECURITY DEFINER';
  END IF;
  IF NOT (SELECT array_to_string(proconfig,',') LIKE '%search_path=""%' FROM pg_catalog.pg_proc WHERE oid=v_rpc) THEN
    RAISE EXCEPTION 'Support action RPC must use an empty search_path';
  END IF;
  IF has_function_privilege('anon',v_rpc,'EXECUTE')
     OR has_function_privilege('authenticated',v_rpc,'EXECUTE')
     OR NOT has_function_privilege('service_role',v_rpc,'EXECUTE') THEN
    RAISE EXCEPTION 'Support action RPC execution grants are unsafe';
  END IF;
  IF has_table_privilege('service_role','public.audit_logs','INSERT')
     OR has_table_privilege('service_role','public.administrative_activity_logs','INSERT') THEN
    RAISE EXCEPTION 'Support audit records must be appended only through controlled security-definer functions';
  END IF;
  RAISE NOTICE 'Stage 9.5.186 staff support action smoke passed.';
END $$;
