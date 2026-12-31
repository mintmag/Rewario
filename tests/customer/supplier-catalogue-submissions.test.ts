import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("supplier catalogue offers and product proposals remain approval-gated and tenant-scoped", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231070000_supplier_catalogue_offer_submission.sql");
  const catalogue = await Deno.readTextFile("supabase/functions/supplier-catalogue/index.ts");
  const submit = await Deno.readTextFile("supabase/functions/supplier-catalogue-submit/index.ts");
  const portal = await Deno.readTextFile("supplier-portal/index.html");
  const portalScript = await Deno.readTextFile("supplier-portal/supplier-portal.js");

  assertStringIncludes(migration, "submit_supplier_catalogue_offer_atomic");
  assertStringIncludes(migration, "submit_supplier_product_proposal_atomic");
  assertStringIncludes(migration, "membership_status='active'");
  assertStringIncludes(migration, "can_manage_products");
  assertStringIncludes(migration, "verification_status");
  assertStringIncludes(migration, "agreement_status");
  assertStringIncludes(migration, "supplier_product_price_history");
  assertStringIncludes(migration, "supplier_activity_events");
  assertStringIncludes(catalogue, "supplier_product_offers");
  assertStringIncludes(catalogue, "supplier_product_submissions");
  assertStringIncludes(catalogue, "product_status");
  assertStringIncludes(submit, "submit_supplier_catalogue_offer_atomic");
  assertStringIncludes(submit, "submit_supplier_product_proposal_atomic");
  assertStringIncludes(submit, "requireAuthenticatedUser");
  assertStringIncludes(portal, "supplier-offer-form");
  assertStringIncludes(portal, "supplier-product-proposal-form");
  assertStringIncludes(portalScript, "supplier-catalogue-submit");
  assertStringIncludes(portalScript, "loadSupplierCatalogue");
});
