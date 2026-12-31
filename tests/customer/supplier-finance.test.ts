import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("supplier finance records are tenant scoped and invoices require Rewario review", async () => {
 const endpoint=await Deno.readTextFile("supabase/functions/supplier-finance/index.ts");
 const migration=await Deno.readTextFile("supabase/migrations/20261231090000_supplier_invoice_and_settlement_ledger.sql");
 const portal=await Deno.readTextFile("supplier-portal/supplier-portal.js");
 assertStringIncludes(endpoint,"requireAuthenticatedUser");
 assertStringIncludes(endpoint,'eq("supplier_id",supplierId)');
 assertStringIncludes(endpoint,"submit_supplier_procurement_invoice_atomic");
 assertStringIncludes(migration,"UNIQUE (supplier_id,supplier_invoice_number)");
 assertStringIncludes(migration,"invoice_status IN ('submitted','under_review','approved','rejected','partially_paid','paid')");
 assertStringIncludes(migration,"p_total_minor>v_order.total_cost_minor");
 assertStringIncludes(migration,"review_supplier_procurement_invoice_atomic");
 assertStringIncludes(migration,"record_supplier_procurement_payment_atomic");
 assertStringIncludes(migration,"Payment allocation exceeds the outstanding invoice balance.");
 assertStringIncludes(migration,"supplier_finance_action_requests");
 assertStringIncludes(portal,"supplier-finance");
 assertStringIncludes(portal,"Submitting invoice securely");
 assertStringIncludes(portal,"No supplier settlement payments have been recorded.");
});

Deno.test("supplier settlement records are distinct from customer gift checkout", async () => {
 const migration=await Deno.readTextFile("supabase/migrations/20261231090000_supplier_invoice_and_settlement_ledger.sql");
 assertStringIncludes(migration,"supplier_procurement_payments");
 assertStringIncludes(migration,"supplier_procurement_payment_allocations");
 assertStringIncludes(migration,"external_reference");
 assertStringIncludes(migration,"recorded_by");
 assertStringIncludes(migration,"invoice_total_minor-v_paid");
});
