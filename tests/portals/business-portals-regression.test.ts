function includes(source: string, expected: string, label: string) {
  if (!source.includes(expected)) throw new Error(label + ": missing " + expected);
}
Deno.test("merchant portal is private and uses approved portal services", async () => {
  const html = await Deno.readTextFile(new URL("../../merchant/index.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../merchant/merchant.js", import.meta.url));
  includes(html, 'name="robots" content="noindex,nofollow,noarchive"', "private merchant portal");
  includes(js, '"merchant-portal-access"', "merchant membership verification");
  includes(js, '"merchant-portal-submissions"', "server-reviewed merchant submissions");
  includes(js, 'Idempotency-Key', "idempotent store/listing submissions");
  includes(js, 'action:"store_update"', "merchant store update workflow");
  includes(js, 'action:"listing_update"', "merchant listing update workflow");
  includes(js, 'expectedUpdatedAt', "optimistic concurrency checks");
  includes(js, 'textContent', "safe DOM rendering");
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/merchant-portal-submissions/index.ts", import.meta.url));
  includes(endpoint, '.eq("user_id", user.id)', "merchant membership ownership");
  includes(endpoint, 'p_idempotency_key', "atomic idempotent merchant submissions");
  const accessEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/merchant-portal-access/index.ts", import.meta.url));
  includes(accessEndpoint, "approveOrPublish: false", "merchant cannot self-approve or publish");
  if (js.includes("service_role") || js.includes("innerHTML")) throw new Error("Merchant portal must not expose service credentials or inject HTML.");
});
Deno.test("supplier portal is private and shows only authorised purchase orders", async () => {
  const html = await Deno.readTextFile(new URL("../../supplier/index.html", import.meta.url));
  const js = await Deno.readTextFile(new URL("../../supplier/supplier.js", import.meta.url));
  includes(html, 'name="robots" content="noindex,nofollow,noarchive"', "private supplier portal");
  includes(js, '"supplier-portal-access"', "supplier membership verification");
  includes(js, '"supplier-procurement-orders"', "supplier-scoped purchase orders");
  includes(js, '"supplier-procurement-acknowledge"', "audited supplier purchase-order acknowledgement");
  includes(js, "idempotencyKey:key", "stable acknowledgement retry key");
  includes(js, "expectedUpdatedAt:order.updatedAt", "supplier acknowledgement concurrency guard");
  includes(js, 'textContent', "safe DOM rendering");
  const actionEndpoint = await Deno.readTextFile(new URL("../../supabase/functions/supplier-procurement-acknowledge/index.ts", import.meta.url));
  includes(actionEndpoint, "acknowledge_supplier_procurement_order_atomic", "atomic supplier acknowledgement RPC");
  includes(actionEndpoint, "p_idempotency_key", "supplier acknowledgement idempotency protection");
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/supplier-procurement-orders/index.ts", import.meta.url));
  includes(endpoint, '.eq("supplier_id", supplierId)', "supplier-scoped purchase orders");
  includes(endpoint, '.eq("membership_status", "active")', "active supplier membership");
  includes(endpoint, 'verification_status !== "verified"', "supplier verification gate");
  if (js.includes("service_role") || js.includes("innerHTML")) throw new Error("Supplier portal must not expose service credentials or inject HTML.");
});
