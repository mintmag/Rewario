import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const migration = await Deno.readTextFile("supabase/migrations/20261231100000_supplier_finance_admin_controls.sql");
const endpoint = await Deno.readTextFile("supabase/functions/admin-supplier-finance/index.ts");
const page = await Deno.readTextFile("admin/suppliers/index.html");
const portal = await Deno.readTextFile("admin/suppliers/suppliers.js");
const documentMigration = await Deno.readTextFile("supabase/migrations/20261231110000_supplier_invoice_private_documents.sql");
const documentEndpoint = await Deno.readTextFile("supabase/functions/supplier-invoice-documents/index.ts");
const supplierPortal = await Deno.readTextFile("supplier-portal/supplier-portal.js");
const supplierPage = await Deno.readTextFile("supplier-portal/index.html");
const supplierFinanceEndpoint = await Deno.readTextFile("supabase/functions/supplier-finance/index.ts");
const cors = await Deno.readTextFile("supabase/functions/_shared/cors.ts");
const reportingMigration = await Deno.readTextFile("supabase/migrations/20261231120000_supplier_finance_reconciliation_reporting.sql");

Deno.test("supplier finance writes enforce current global permission in PostgreSQL", () => {
  assertStringIncludes(migration, "assert_global_supplier_finance_admin");
  assertStringIncludes(migration, "ur.role_key='super_admin'");
  assertStringIncludes(migration, "rp.permission_key='review_suppliers'");
  assertStringIncludes(migration, "up.permission_key='review_suppliers'");
  assertStringIncludes(migration, "REVOKE ALL ON FUNCTION public.review_supplier_procurement_invoice_atomic(uuid,uuid,text,text)");
  assertStringIncludes(migration, "p_idempotency_key uuid,p_payload_hash text");
  assertStringIncludes(migration, "PERFORM public.assert_global_supplier_finance_admin(p_actor_user_id)");
});

Deno.test("admin finance endpoint authenticates and requires global supplier review permission", () => {
  assertStringIncludes(endpoint, "requireAuthenticatedUser");
  assertStringIncludes(endpoint, 'requireAnyPermission(user.id,["review_suppliers"]');
  assertStringIncludes(endpoint, "admin-supplier-finance");
  assertStringIncludes(endpoint, "review_supplier_procurement_invoice_atomic");
  assertStringIncludes(endpoint, "record_supplier_procurement_payment_atomic");
  assertStringIncludes(endpoint, "external_reference");
});

Deno.test("supplier finance administration exposes review and actual-payment workflows", () => {
  assertStringIncludes(page, 'id="supplier-finance-panel"');
  assertStringIncludes(portal, "/functions/v1/admin-supplier-finance");
  assertStringIncludes(portal, "Approve invoice");
  assertStringIncludes(portal, "Reject invoice");
  assertStringIncludes(portal, "Record completed payment");
  assertStringIncludes(portal, "This does not send money.");
});

Deno.test("supplier finance UI does not fabricate partner or invoice records", () => {
  assertStringIncludes(portal, "No supplier invoices have been submitted.");
  assertEquals(portal.includes("INSERT INTO"), false);
});

Deno.test("supplier invoice PDFs use private storage and verified-document approval gate", () => {
  assertStringIncludes(documentMigration, "rewario-supplier-invoice-private");
  assertStringIncludes(documentMigration, "public=false");
  assertStringIncludes(documentMigration, "file_size_bytes BETWEEN 1 AND 10485760");
  assertStringIncludes(documentMigration, "sha256_hex");
  assertStringIncludes(documentMigration, "review_supplier_invoice_document_atomic");
  assertStringIncludes(documentMigration, "invoice_document_access_link_issued");
  assertStringIncludes(documentMigration, "latest.uploaded_at DESC");
  assertStringIncludes(documentMigration, "The invoice document uploader cannot verify or reject their own upload.");
  assertStringIncludes(documentEndpoint, "requireAuthenticatedUser");
  assertStringIncludes(documentEndpoint, "X-Supplier-Id");
  assertStringIncludes(documentEndpoint, "X-Invoice-Id");
  assertStringIncludes(documentEndpoint, "createSignedUrl");
  assertStringIncludes(documentEndpoint, "review_supplier_invoice_document_atomic");
});

Deno.test("supplier portal requires and uploads a supporting PDF with tenant-scoped invoice identifiers", () => {
  assertStringIncludes(supplierPage, 'id="supplier-invoice-pdf"');
  assertStringIncludes(supplierPortal, "uploadSupplierInvoicePdf");
  assertStringIncludes(supplierPortal, "/functions/v1/supplier-invoice-documents");
  assertStringIncludes(supplierPortal, "X-Supplier-Id");
  assertStringIncludes(supplierPortal, "X-Invoice-Id");
  assertStringIncludes(supplierPortal, "data.documents");
});

Deno.test("supplier portal finance module has one complete loader and permitted upload headers", () => {
  assertEquals(supplierPortal.split("async function loadSupplierFinance(){").length - 1, 1);
  assertStringIncludes(supplierPortal, "currencySelect=document.querySelector");
  assertStringIncludes(cors, '"x-supplier-id"');
  assertStringIncludes(cors, '"x-invoice-id"');
  assertStringIncludes(cors, '"x-file-name"');
});

Deno.test("finance reviewers receive short-lived private PDF links and document decisions", () => {
  assertStringIncludes(endpoint, "supplier_procurement_invoice_documents");
  assertStringIncludes(endpoint, "createSignedUrl");
  assertStringIncludes(endpoint, "invoice_document_access_link_issued");
  assertStringIncludes(portal, "Verify PDF");
  assertStringIncludes(portal, "Reject PDF");
  assertStringIncludes(portal, "download_url");
});

Deno.test("supplier finance reports aggregate the full ledger and expose reconciliation exceptions", () => {
  assertStringIncludes(reportingMigration, "get_supplier_finance_reconciliation_report");
  assertStringIncludes(reportingMigration, "assert_global_supplier_finance_admin");
  assertStringIncludes(reportingMigration, "outstanding_minor");
  assertStringIncludes(reportingMigration, "overdue_minor");
  assertStringIncludes(reportingMigration, "payment_allocation_mismatch");
  assertStringIncludes(reportingMigration, "invoice_status_balance_mismatch");
  assertStringIncludes(reportingMigration, "is_exception_list_truncated");
  assertStringIncludes(endpoint, "get_supplier_finance_reconciliation_report");
  assertStringIncludes(portal, "financeRenderReport");
  assertStringIncludes(page, "supplier-finance-report");
});

const paymentEvidenceMigration = await Deno.readTextFile("supabase/migrations/20270101010000_supplier_payment_evidence_verification.sql");
const paymentEvidenceEndpoint = await Deno.readTextFile("supabase/functions/supplier-payment-evidence/index.ts");

Deno.test("supplier finance hides internal reviewer notes except actionable rejection feedback", () => {
  assertStringIncludes(supplierFinanceEndpoint, 'review_note:doc.document_status==="rejected"?doc.review_note:null');
  assertStringIncludes(supplierFinanceEndpoint, 'review_note:i.invoice_status==="rejected"?i.review_note:null');
});

Deno.test("supplier portal reconciles invoice balances to individual recorded payment allocations", () => {
  assertStringIncludes(supplierFinanceEndpoint, "allocations:allocations.data||[]");
  assertStringIncludes(supplierPortal, "invoiceAllocations=(data.allocations||[]).filter(allocation=>allocation.invoice_id===invoice.id)");
  assertStringIncludes(supplierPortal, "Settlement allocation · ");
  assertStringIncludes(supplierPortal, "payment.payment_reference");
});

Deno.test("supplier payments require independently verified private evidence", () => {
  assertStringIncludes(paymentEvidenceMigration, "rewario-supplier-payment-evidence-private");
  assertStringIncludes(paymentEvidenceMigration, "public=false");
  assertStringIncludes(paymentEvidenceMigration, "register_supplier_payment_evidence");
  assertStringIncludes(paymentEvidenceMigration, "review_supplier_payment_evidence_atomic");
  assertStringIncludes(paymentEvidenceMigration, "The payment evidence uploader cannot review their own upload.");
  assertStringIncludes(paymentEvidenceMigration, "supplier_payment_requires_verified_evidence");
  assertStringIncludes(paymentEvidenceMigration, "evidence_status='verified'");
  assertStringIncludes(paymentEvidenceMigration, "WHERE evidence_status<>'rejected'");
  assertStringIncludes(paymentEvidenceMigration, "invoice_id=p_invoice_id");
  assertStringIncludes(paymentEvidenceMigration, "Matching independently verified payment evidence for this invoice is required.");
  assertStringIncludes(paymentEvidenceEndpoint, "requireAnyPermission(user.id,[\"review_suppliers\"]");
  assertStringIncludes(paymentEvidenceEndpoint, "createSignedUrl");
  assertStringIncludes(paymentEvidenceEndpoint, "bytes[0]===0x89");
  assertStringIncludes(paymentEvidenceEndpoint, "payment_evidence_access_link_issued");
  assertStringIncludes(cors, '"x-external-reference"');
  assertStringIncludes(cors, '"x-amount-minor"');
  assertStringIncludes(portal, "Upload private payment evidence");
  assertStringIncludes(portal, "Verify payment evidence");
  assertStringIncludes(portal, "supplier-payment-evidence");
});
