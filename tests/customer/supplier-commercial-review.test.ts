import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("supplier commercial updates remain review-gated and admin decisions are permission-scoped", async () => {
  const migration=await Deno.readTextFile("supabase/migrations/20261231080000_supplier_offer_change_requests.sql");
  const supplierEndpoint=await Deno.readTextFile("supabase/functions/supplier-offer-change-request/index.ts");
  const adminEndpoint=await Deno.readTextFile("supabase/functions/admin-supplier-catalogue/index.ts");
  const supplierPortal=await Deno.readTextFile("supplier-portal/supplier-portal.js");
  const adminPage=await Deno.readTextFile("admin/suppliers/index.html");
  const adminScript=await Deno.readTextFile("admin/suppliers/suppliers.js");

  assertStringIncludes(migration,"supplier_offer_change_requests");
  assertStringIncludes(migration,"can_manage_prices");
  assertStringIncludes(migration,"can_manage_inventory");
  assertStringIncludes(migration,"review_supplier_offer_change_atomic");
  assertStringIncludes(migration,"review_supplier_product_offer_atomic");
  assertStringIncludes(migration,"review_supplier_product_submission_atomic");
  assertStringIncludes(migration,"product_status='under_review'");
  assertStringIncludes(supplierEndpoint,"submit_supplier_offer_change_atomic");
  assertStringIncludes(supplierEndpoint,"Current approved values remain unchanged");
  assertStringIncludes(adminEndpoint,"requireAnyPermission(user.id,[\"review_suppliers\"]");
  assertStringIncludes(adminEndpoint,"review_supplier_product_submission_atomic");
  assertStringIncludes(supplierPortal,"supplier-offer-change-request");
  assertStringIncludes(supplierPortal,"supplier-change-requests-list");
  assertStringIncludes(adminPage,"supplier-catalogue-review-panel");
  assertStringIncludes(adminScript,"loadSupplierCatalogueReview");
});
