-- Stage 9.5.198 — private support SLA performance report smoke.
DO $$
DECLARE v_oid OID;
BEGIN
 SELECT 'public.admin_support_sla_performance_report(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure::oid INTO v_oid;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE oid=v_oid AND prosecdef) THEN
  RAISE EXCEPTION 'SLA performance report must be SECURITY DEFINER.';
 END IF;
 IF has_function_privilege('anon',v_oid,'EXECUTE')
  OR has_function_privilege('authenticated',v_oid,'EXECUTE')
  OR NOT has_function_privilege('service_role',v_oid,'EXECUTE') THEN
  RAISE EXCEPTION 'SLA report execution grants are not private.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname='public'
  AND indexname='idx_support_ticket_events_sla_report') THEN
  RAISE EXCEPTION 'SLA event reporting index is missing.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_indexes WHERE schemaname='public'
  AND indexname='idx_support_tickets_created_at_report') THEN
  RAISE EXCEPTION 'SLA report ticket date index is missing.';
 END IF;
 BEGIN
  PERFORM public.admin_support_sla_performance_report(
   gen_random_uuid(),now()-INTERVAL '91 days',now());
  RAISE EXCEPTION 'SLA report must reject ranges longer than 90 days.';
 EXCEPTION WHEN invalid_parameter_value THEN NULL;
 END;
END $$;
