-- Stage 9.5.193 — complete-ledger supplier finance reconciliation and reporting.
-- Aggregates the entire ledger in PostgreSQL; dashboard pagination never truncates totals.
BEGIN;
CREATE OR REPLACE FUNCTION public.get_supplier_finance_reconciliation_report(p_actor_user_id uuid,p_as_of_date date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_summary jsonb; v_exceptions jsonb;
BEGIN
 IF p_actor_user_id IS NULL OR p_as_of_date IS NULL OR p_as_of_date>CURRENT_DATE THEN
  RAISE EXCEPTION 'A valid reporting actor and as-of date are required.' USING ERRCODE='22023';
 END IF;
 PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id);
 WITH invoice_rollup AS (
  SELECT i.id,i.supplier_id,i.invoice_reference,i.currency_code,i.invoice_total_minor,i.invoice_status,i.due_date,
   COALESCE(sum(a.amount_minor),0)::bigint AS allocated_minor
  FROM public.supplier_procurement_invoices i
  LEFT JOIN public.supplier_procurement_payment_allocations a ON a.invoice_id=i.id GROUP BY i.id
 ), invoice_currency AS (
  SELECT currency_code,count(*)::integer AS invoice_count,
   count(*) FILTER(WHERE invoice_status='submitted')::integer AS submitted_count,
   count(*) FILTER(WHERE invoice_status='under_review')::integer AS under_review_count,
   count(*) FILTER(WHERE invoice_status='rejected')::integer AS rejected_count,
   count(*) FILTER(WHERE invoice_status IN('approved','partially_paid','paid'))::integer AS approved_count,
   count(*) FILTER(WHERE invoice_status='paid')::integer AS paid_invoice_count,
   COALESCE(sum(invoice_total_minor) FILTER(WHERE invoice_status<>'rejected'),0)::bigint AS invoiced_minor,
   COALESCE(sum(invoice_total_minor) FILTER(WHERE invoice_status IN('approved','partially_paid','paid')),0)::bigint AS approved_payable_minor,
   COALESCE(sum(allocated_minor) FILTER(WHERE invoice_status IN('approved','partially_paid','paid')),0)::bigint AS allocated_to_invoices_minor,
   COALESCE(sum(GREATEST(invoice_total_minor-allocated_minor,0)) FILTER(WHERE invoice_status IN('approved','partially_paid','paid')),0)::bigint AS outstanding_minor,
   COALESCE(sum(GREATEST(invoice_total_minor-allocated_minor,0)) FILTER(WHERE invoice_status IN('approved','partially_paid','paid') AND due_date<p_as_of_date),0)::bigint AS overdue_minor,
   count(*) FILTER(WHERE invoice_status IN('approved','partially_paid','paid') AND due_date<p_as_of_date AND invoice_total_minor>allocated_minor)::integer AS overdue_invoice_count
  FROM invoice_rollup GROUP BY currency_code
 ), payment_rollup AS (
  SELECT p.currency_code,count(*)::integer AS payment_count,
   COALESCE(sum(p.amount_minor),0)::bigint AS recorded_payment_minor,
   COALESCE(sum(COALESCE(a.allocated_minor,0)),0)::bigint AS payment_allocated_minor,
   COALESCE(sum(GREATEST(p.amount_minor-COALESCE(a.allocated_minor,0),0)),0)::bigint AS unallocated_payment_minor
  FROM public.supplier_procurement_payments p
  LEFT JOIN(SELECT payment_id,sum(amount_minor)::bigint AS allocated_minor FROM public.supplier_procurement_payment_allocations GROUP BY payment_id)a ON a.payment_id=p.id
  GROUP BY p.currency_code
 ), currency_codes AS(SELECT currency_code FROM invoice_currency UNION SELECT currency_code FROM payment_rollup)
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'currency_code',c.currency_code,'invoice_count',COALESCE(i.invoice_count,0),
  'submitted_count',COALESCE(i.submitted_count,0),'under_review_count',COALESCE(i.under_review_count,0),
  'rejected_count',COALESCE(i.rejected_count,0),'approved_count',COALESCE(i.approved_count,0),
  'paid_invoice_count',COALESCE(i.paid_invoice_count,0),'invoiced_minor',COALESCE(i.invoiced_minor,0)::text,
  'approved_payable_minor',COALESCE(i.approved_payable_minor,0)::text,
  'allocated_to_invoices_minor',COALESCE(i.allocated_to_invoices_minor,0)::text,
  'outstanding_minor',COALESCE(i.outstanding_minor,0)::text,'overdue_minor',COALESCE(i.overdue_minor,0)::text,
  'overdue_invoice_count',COALESCE(i.overdue_invoice_count,0),'payment_count',COALESCE(p.payment_count,0),
  'recorded_payment_minor',COALESCE(p.recorded_payment_minor,0)::text,
  'payment_allocated_minor',COALESCE(p.payment_allocated_minor,0)::text,
  'unallocated_payment_minor',COALESCE(p.unallocated_payment_minor,0)::text
 )ORDER BY c.currency_code),'[]'::jsonb) INTO v_summary
 FROM currency_codes c LEFT JOIN invoice_currency i USING(currency_code) LEFT JOIN payment_rollup p USING(currency_code);

 WITH payment_allocations AS(
  SELECT p.id,p.payment_reference,p.supplier_id,p.currency_code,p.amount_minor,
   COALESCE(sum(a.amount_minor),0)::bigint AS allocated_minor,count(a.id)::integer AS allocation_count,
   bool_or(a.supplier_id<>p.supplier_id OR i.supplier_id<>p.supplier_id OR i.currency_code<>p.currency_code) AS mismatch
  FROM public.supplier_procurement_payments p
  LEFT JOIN public.supplier_procurement_payment_allocations a ON a.payment_id=p.id
  LEFT JOIN public.supplier_procurement_invoices i ON i.id=a.invoice_id GROUP BY p.id
 ), issues AS(
  SELECT 'payment_allocation_mismatch'::text AS issue_type,id AS record_id,payment_reference AS record_reference,currency_code,
   jsonb_build_object('payment_minor',amount_minor::text,'allocated_minor',allocated_minor::text,'allocation_count',allocation_count) AS details
  FROM payment_allocations WHERE allocated_minor<>amount_minor OR mismatch IS TRUE
  UNION ALL
  SELECT 'invoice_overallocated',i.id,i.invoice_reference,i.currency_code,
   jsonb_build_object('invoice_minor',i.invoice_total_minor::text,'allocated_minor',i.allocated_minor::text)
  FROM(SELECT inv.id,inv.invoice_reference,inv.currency_code,inv.invoice_total_minor,COALESCE(sum(a.amount_minor),0)::bigint AS allocated_minor
   FROM public.supplier_procurement_invoices inv LEFT JOIN public.supplier_procurement_payment_allocations a ON a.invoice_id=inv.id GROUP BY inv.id)i
  WHERE i.allocated_minor>i.invoice_total_minor
  UNION ALL
  SELECT 'invoice_status_balance_mismatch',i.id,i.invoice_reference,i.currency_code,
   jsonb_build_object('status',i.invoice_status,'invoice_minor',i.invoice_total_minor::text,'allocated_minor',i.allocated_minor::text)
  FROM(SELECT inv.id,inv.invoice_reference,inv.currency_code,inv.invoice_total_minor,inv.invoice_status,COALESCE(sum(a.amount_minor),0)::bigint AS allocated_minor
   FROM public.supplier_procurement_invoices inv LEFT JOIN public.supplier_procurement_payment_allocations a ON a.invoice_id=inv.id GROUP BY inv.id)i
  WHERE(i.invoice_status='paid' AND i.allocated_minor<>i.invoice_total_minor)
   OR(i.invoice_status='partially_paid' AND(i.allocated_minor<=0 OR i.allocated_minor>=i.invoice_total_minor))
   OR(i.invoice_status='approved' AND i.allocated_minor<>0)
  UNION ALL
  SELECT 'allocation_to_ineligible_invoice',i.id,i.invoice_reference,i.currency_code,
   jsonb_build_object('status',i.invoice_status,'allocated_minor',i.allocated_minor::text)
  FROM(
   SELECT inv.id,inv.invoice_reference,inv.currency_code,inv.invoice_status,
    COALESCE(sum(a.amount_minor),0)::bigint AS allocated_minor
   FROM public.supplier_procurement_invoices inv
   JOIN public.supplier_procurement_payment_allocations a ON a.invoice_id=inv.id
   GROUP BY inv.id
  )i
  WHERE i.invoice_status IN('submitted','under_review','rejected') AND i.allocated_minor>0
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('issue_type',issue_type,'record_id',record_id,
  'record_reference',record_reference,'currency_code',currency_code,'details',details)
  ORDER BY issue_type,record_reference),'[]'::jsonb)
 INTO v_exceptions FROM(SELECT * FROM issues ORDER BY issue_type,record_reference LIMIT 500)q;

 RETURN jsonb_build_object('as_of_date',p_as_of_date,'generated_at',clock_timestamp(),
  'currency_summaries',v_summary,'exceptions',v_exceptions,'exception_count',jsonb_array_length(v_exceptions),
  'exception_limit',500,'is_exception_list_truncated',jsonb_array_length(v_exceptions)=500);
END
$function$;
REVOKE ALL ON FUNCTION public.get_supplier_finance_reconciliation_report(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_supplier_finance_reconciliation_report(uuid,date) TO service_role;
COMMIT;
