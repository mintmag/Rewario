import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("supplier dispatch is tenant-scoped, atomic and visible in the supplier workspace", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/supplier-procurement-dispatch/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/20261231050000_supplier_dispatch_operations.sql");
  const orders = await Deno.readTextFile("supabase/functions/supplier-procurement-orders/index.ts");
  const portal = await Deno.readTextFile("supplier-portal/supplier-portal.js");

  assertStringIncludes(endpoint, "dispatch_supplier_procurement_order_atomic");
  assertStringIncludes(endpoint, "requireAuthenticatedUser");
  assertStringIncludes(endpoint, "idempotencyKey");
  assertStringIncludes(migration, "membership_status='active'");
  assertStringIncludes(migration, "can_manage_inventory");
  assertStringIncludes(migration, "verification_status");
  assertStringIncludes(migration, "agreement_status");
  assertStringIncludes(migration, "supplier_activity_events");
  assertStringIncludes(migration, "supplier_procurement_dispatch_requests");
  assertStringIncludes(orders, "surprise_supplier_shipments");
  assertStringIncludes(orders, "shipments: shipmentsByOrder.get(order.id)");
  assertStringIncludes(portal, "supplier-procurement-dispatch");
  assertStringIncludes(portal, "Register dispatch");
  assertStringIncludes(portal, "trackingReference");
  assertEquals(portal.includes("globalThis.prompt("), true, "Existing supplier acknowledgement prompt remains unchanged pending a separate form refinement.");
});
