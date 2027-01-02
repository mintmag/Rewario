DO $test$
DECLARE v_def text;
BEGIN
 IF to_regclass('public.supplier_procurement_invoices') IS NULL OR to_regclass('public.supplier_procurement_payments') IS NULL OR to_regclass('public.supplier_procurement_payment_allocations') IS NULL THEN
  RAISE EXCEPTION 'Supplier invoice and settlement tables are missing.';
 END IF;
 IF has_table_privilege('authenticated','public.supplier_procurement_invoices','SELECT') OR has_table_privilege('anon','public.supplier_procurement_invoices','SELECT') THEN
  RAISE EXCEPTION 'Supplier invoices must not be directly readable by clients.';
 END IF;
 IF has_table_privilege('authenticated','public.supplier_procurement_payments','SELECT') OR has_table_privilege('anon','public.supplier_procurement_payments','SELECT') THEN
  RAISE EXCEPTION 'Supplier payments must not be directly readable by clients.';
 END IF;
 IF NOT has_function_privilege('service_role','public.submit_supplier_procurement_invoice_atomic(uuid,uuid,uuid,text,date,date,text,bigint,text,uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.submit_supplier_procurement_invoice_atomic(uuid,uuid,uuid,text,date,date,text,bigint,text,uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Invoice submission RPC privilege boundary is invalid.';
 END IF;
 IF has_function_privilege('service_role','public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Legacy invoice review RPC must remain disabled.';
 END IF;
 IF NOT has_function_privilege('service_role','public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text,uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Idempotent invoice review RPC privilege boundary is invalid.';
 END IF;
 IF NOT has_function_privilege('service_role','public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,text,uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,text,uuid,text)','EXECUTE') THEN
  RAISE EXCEPTION 'Supplier payment recording RPC privilege boundary is invalid.';
 END IF;
 SELECT pg_get_functiondef('public.record_supplier_procurement_payment_atomic(uuid,uuid,uuid,bigint,text,text,text,timestamp with time zone,text,uuid,text)'::regprocedure) INTO v_def;
 IF position('Payment allocation exceeds the outstanding invoice balance.' IN v_def)=0 OR position('FOR UPDATE' IN v_def)=0 THEN
  RAISE EXCEPTION 'Supplier payment allocation concurrency and balance guards are missing.';
 END IF;
END;
$test$;
