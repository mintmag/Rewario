import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const migration = await Deno.readTextFile("supabase/migrations/20261231100000_supplier_finance_admin_controls.sql");
const endpoint = await Deno.readTextFile("supabase/functions/admin-supplier-finance/index.ts");
const page = await Deno.readTextFile("admin/suppliers/index.html");
const portal = await Deno.readTextFile("admin/suppliers/suppliers.js");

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
