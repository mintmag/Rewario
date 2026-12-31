DO $$
DECLARE v_function regprocedure;
BEGIN
 IF to_regclass('public.supplier_procurement_action_requests') IS NULL THEN RAISE EXCEPTION 'Supplier action idempotency table is missing'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_action_requests'::regclass) THEN RAISE EXCEPTION 'Supplier action requests must have RLS enabled'; END IF;
 IF has_table_privilege('anon','public.supplier_procurement_action_requests','SELECT')
 OR has_table_privilege('authenticated','public.supplier_procurement_action_requests','SELECT')
 OR has_table_privilege('service_role','public.supplier_procurement_action_requests','INSERT')
 OR has_table_privilege('service_role','public.supplier_procurement_action_requests','UPDATE') THEN
  RAISE EXCEPTION 'Supplier action idempotency records must remain private and mutate only through the atomic RPC';
 END IF;
 v_function:='public.acknowledge_supplier_procurement_order_atomic(uuid,uuid,uuid,timestamp with time zone,uuid,text,text,timestamp with time zone,text)'::regprocedure;
 IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_function)
 OR NOT (SELECT array_to_string(proconfig,',') LIKE '%search_path=""%' FROM pg_proc WHERE oid=v_function) THEN
  RAISE EXCEPTION 'Supplier acknowledgement RPC must be SECURITY DEFINER with an empty search_path';
 END IF;
 IF has_function_privilege('anon',v_function,'EXECUTE')
 OR has_function_privilege('authenticated',v_function,'EXECUTE')
 OR NOT has_function_privilege('service_role',v_function,'EXECUTE') THEN
  RAISE EXCEPTION 'Supplier acknowledgement RPC execution grants are unsafe';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.supplier_activity_events'::regclass AND conname='supplier_activity_events_event_type_check') THEN
  RAISE EXCEPTION 'Supplier activity event contract is missing';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.supplier_activity_events'::regclass AND conname='supplier_activity_events_event_type_check' AND pg_get_constraintdef(oid) LIKE '%verification_evidence_uploaded%' AND pg_get_constraintdef(oid) LIKE '%agreement_expired%' AND pg_get_constraintdef(oid) LIKE '%procurement_order_acknowledged%') THEN
  RAISE EXCEPTION 'Supplier procurement migration must preserve earlier evidence and agreement activity events';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.supplier_activity_events'::regclass AND conname='supplier_activity_events_target_type_check' AND pg_get_constraintdef(oid) LIKE '%verification_evidence%' AND pg_get_constraintdef(oid) LIKE '%procurement_order%') THEN
  RAISE EXCEPTION 'Supplier procurement migration must preserve evidence target types';
 END IF;
 RAISE NOTICE 'Stage 9.5.185 supplier procurement acknowledgement smoke passed.';
END $$;
