-- Stage 9.5.193 — full-ledger reconciliation reporting security and coverage.
DO $test$
DECLARE v_fn regprocedure; v_def text;
BEGIN
 v_fn:=to_regprocedure('public.get_supplier_finance_reconciliation_report(uuid,date)');
 IF v_fn IS NULL THEN RAISE EXCEPTION 'Supplier finance reconciliation report RPC is missing.'; END IF;
 IF NOT has_function_privilege('service_role',v_fn,'EXECUTE')
 OR has_function_privilege('authenticated',v_fn,'EXECUTE')
 OR has_function_privilege('anon',v_fn,'EXECUTE') THEN
  RAISE EXCEPTION 'Supplier finance reconciliation report must be service-role-only.';
 END IF;
 IF NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_fn)
 OR position('assert_global_supplier_finance_admin' IN pg_get_functiondef(v_fn))=0 THEN
  RAISE EXCEPTION 'Finance report must independently enforce global finance permission.';
 END IF;
 v_def:=pg_get_functiondef(v_fn);
 IF position('supplier_procurement_invoices' IN v_def)=0
 OR position('supplier_procurement_payments' IN v_def)=0
 OR position('supplier_procurement_payment_allocations' IN v_def)=0
 OR position('outstanding_minor' IN v_def)=0
 OR position('overdue_minor' IN v_def)=0
 OR position('payment_allocation_mismatch' IN v_def)=0
 OR position('invoice_status_balance_mismatch' IN v_def)=0
 OR position('allocation_to_ineligible_invoice' IN v_def)=0
 OR position('is_exception_list_truncated' IN v_def)=0 THEN
  RAISE EXCEPTION 'Finance report does not cover complete ledger totals and reconciliation exceptions.';
 END IF;
 RAISE NOTICE 'Supplier finance full-ledger reconciliation reporting boundaries verified.';
END;
$test$;
