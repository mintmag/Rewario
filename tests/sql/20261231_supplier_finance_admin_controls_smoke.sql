-- Stage 9.5.191 — supplier finance administrator and idempotency boundaries.
DO $$
DECLARE
 v_helper regprocedure:=to_regprocedure('public.assert_global_supplier_finance_admin(uuid)');
 v_review regprocedure:=to_regprocedure('public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text)');
 v_old_review regprocedure:=to_regprocedure('public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text)');
 v_payment regprocedure:=to_regprocedure('public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,text,uuid,text)');
BEGIN
 IF v_helper IS NULL OR v_review IS NULL OR v_payment IS NULL OR v_old_review IS NULL THEN
  RAISE EXCEPTION 'Supplier finance authorisation functions are missing.';
 END IF;
 IF NOT has_function_privilege('service_role',v_review,'EXECUTE')
 OR NOT has_function_privilege('service_role',v_payment,'EXECUTE')
 OR has_function_privilege('authenticated',v_review,'EXECUTE')
 OR has_function_privilege('anon',v_review,'EXECUTE') THEN
  RAISE EXCEPTION 'Only the trusted service role can execute the guarded finance actions.';
 END IF;
 IF has_function_privilege('service_role',v_helper,'EXECUTE')
 OR has_function_privilege('authenticated',v_helper,'EXECUTE')
 OR has_function_privilege('anon',v_helper,'EXECUTE') THEN
  RAISE EXCEPTION 'Internal finance permission helper is exposed.';
 END IF;
 IF has_function_privilege('service_role',v_old_review,'EXECUTE')
 OR has_function_privilege('authenticated',v_old_review,'EXECUTE')
 OR has_function_privilege('anon',v_old_review,'EXECUTE') THEN
  RAISE EXCEPTION 'Legacy unkeyed invoice review function remains executable.';
 END IF;
 IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_review)
 OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_payment)
 OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_helper) THEN
  RAISE EXCEPTION 'Finance database functions must use their declared privileged execution context.';
 END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_invoices'::regclass)
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_payments'::regclass)
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_procurement_payment_allocations'::regclass)
 OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.supplier_finance_action_requests'::regclass) THEN
  RAISE EXCEPTION 'Supplier finance tables must retain row-level security.';
 END IF;
 IF has_table_privilege('authenticated','public.supplier_procurement_invoices','SELECT')
 OR has_table_privilege('authenticated','public.supplier_procurement_payments','SELECT')
 OR has_table_privilege('authenticated','public.supplier_procurement_payment_allocations','SELECT')
 OR has_table_privilege('anon','public.supplier_procurement_invoices','SELECT') THEN
  RAISE EXCEPTION 'Supplier finance tables must not be directly readable by client roles.';
 END IF;
 BEGIN
  PERFORM public.assert_global_supplier_finance_admin('00000000-0000-4000-8000-000000000001'::uuid);
  RAISE EXCEPTION 'Unassigned actor unexpectedly passed global supplier finance authorisation.';
 EXCEPTION WHEN insufficient_privilege THEN
  NULL;
 END;
 RAISE NOTICE 'Supplier finance administrator and idempotency boundaries verified.';
END $$;
