import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-supplier-invoice-documents/index.ts", import.meta.url));
const supplierEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/supplier-invoice-documents/index.ts", import.meta.url));
const migration = await Deno.readTextFile(new URL("../../supabase/migrations/20270102030000_supplier_invoice_private_documents_and_approval.sql", import.meta.url));
const page = await Deno.readTextFile(new URL("../../admin/suppliers/index.html", import.meta.url));
const ui = await Deno.readTextFile(new URL("../../admin/suppliers/suppliers.js", import.meta.url));
const supplierPortalUi = await Deno.readTextFile(new URL("../../supplier-portal/supplier-portal.js", import.meta.url));
const supplierOrdersEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/supplier-procurement-orders/index.ts", import.meta.url));
const cors = await Deno.readTextFile(new URL("../../supabase/functions/_shared/cors.ts", import.meta.url));

Deno.test("invoice documents use a private PDF-only bucket and server-side storage access", () => {
  assertStringIncludes(migration, "rewario-supplier-invoices-private");
  assertStringIncludes(migration, "public=FALSE");
  assertStringIncludes(migration, "ARRAY['application/pdf']::text[]");
  assertStringIncludes(migration, "ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY");
  assertStringIncludes(migration, "FROM PUBLIC,anon,authenticated,service_role");
  assert(!migration.includes("CREATE POLICY"));
  assertStringIncludes(endpoint, "createSignedUrl");
  assertStringIncludes(endpoint, "cacheControl: \"no-store\"");
});

Deno.test("invoice uploads are bounded, signature checked, hashed and idempotent", () => {
  assertStringIncludes(endpoint, "MAX_FILE_BYTES = 10 * 1024 * 1024");
  assertStringIncludes(endpoint, 'new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-"');
  assertStringIncludes(endpoint, 'crypto.subtle.digest("SHA-256", input)');
  assertStringIncludes(endpoint, "Idempotency-Key");
  assertStringIncludes(endpoint, "upsert: false");
  assertStringIncludes(migration, "create_supplier_invoice_upload_session");
  assertStringIncludes(migration, "complete_supplier_invoice_upload");
  assertStringIncludes(migration, "supplier_invoice_upload_pending_number_idx");
  assertStringIncludes(migration, "Invoice total exceeds the remaining purchase-order value.");
  assertStringIncludes(migration, "supplier_invoice_unique_supplier_number_idx");
  assertStringIncludes(migration, "WHERE invoice_status<>'rejected'");
  assertStringIncludes(migration, "lower(invoice_number)");
  assertStringIncludes(migration, "uploaded_by_user_id");
  assertStringIncludes(endpoint, "status: 409");
  assertStringIncludes(endpoint, "verifyInvoiceDocumentIntegrity");
  assertStringIncludes(endpoint, "sha256(bytes) === invoice.data.sha256_hex");
});

Deno.test("invoice review and approval require separate permissions and different administrators", () => {
  assertStringIncludes(endpoint, '"review_supplier_invoices"');
  assertStringIncludes(endpoint, '"approve_supplier_invoices"');
  assertStringIncludes(migration, "v_invoice.uploaded_by_user_id=p_reviewer_user_id");
  assertStringIncludes(migration, "v_invoice.verified_by_admin_user_id=p_approver_user_id");
  assertStringIncludes(migration, "v_invoice.uploaded_by_user_id=p_approver_user_id");
  assertStringIncludes(migration, "invoice_status<>'verified'");
  assertStringIncludes(migration, "public.record_admin_activity");
});

Deno.test("invoice approval is impossible before independent document verification", () => {
  assertStringIncludes(migration, "v_invoice.invoice_status<>'verified'");
  assertStringIncludes(migration, "Only independently verified invoices may be approved");
  assertStringIncludes(migration, "supplier_invoice_verified");
  assertStringIncludes(migration, "supplier_invoice_approved");
});

Deno.test("admin supplier workspace exposes private invoice upload, review and approval controls", () => {
  assertStringIncludes(page, 'id="supplier-invoice-panel"');
  assertStringIncludes(page, 'id="supplier-invoice-upload"');
  assertStringIncludes(ui, "openSupplierInvoices");
  assertStringIncludes(ui, "supplier-invoice-documents");
  assertStringIncludes(ui, "Approve for accounts payable");
  assertStringIncludes(ui, "Verify document");
  assertStringIncludes(supplierEndpoint, "supplier_members");
  assertStringIncludes(supplierEndpoint, '["owner","manager"]');
  assertStringIncludes(supplierEndpoint, "p_record_admin_audit: false");
});


Deno.test("supplier invoice submission is limited to owner and manager portal members", () => {
  assertStringIncludes(supplierOrdersEndpoint, "submitInvoices");
  assertStringIncludes(supplierPortalUi, "canSubmitInvoices");
  assertStringIncludes(supplierPortalUi, "supplier-invoice-history");
  assertStringIncludes(supplierEndpoint, "Supplier invoice status loaded");
  assertStringIncludes(supplierPortalUi, "supplier-invoice-documents");
  assertStringIncludes(supplierPortalUi, "Submit invoice securely");
  assertStringIncludes(supplierEndpoint, "Only an active supplier owner or manager may submit invoices");
});

Deno.test("supplier invoice custom headers pass the shared CORS preflight allow-list", () => {
  assertStringIncludes(cors, '"x-supplier-id"');
  assertStringIncludes(cors, '"x-procurement-order-id"');
  assertStringIncludes(cors, '"x-invoice-number"');
  assertStringIncludes(cors, '"x-invoice-date"');
  assertStringIncludes(cors, '"x-invoice-currency"');
  assertStringIncludes(cors, '"x-invoice-amount-minor"');
});