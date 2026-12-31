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

Deno.test("corporate workspace safely previews approved brand logos and sender identity", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/corporate.service.js", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../customer/corporate/corporate.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/corporate-workspace/index.ts", import.meta.url));
  if (!service.includes('"corporate-workspace"') || !endpoint.includes("createSignedUrl")) throw new Error("Corporate brand logos must use short-lived signed URLs from the authorised workspace endpoint.");
  if (!endpoint.includes("logo_url")) throw new Error("Corporate workspace must return a safe logo URL.");
  if (!page.includes("renderSelectedBrandPreview") || !page.includes("approved_sender_name")) throw new Error("Corporate campaign brand preview is incomplete.");
  if (page.includes("innerHTML")) throw new Error("Corporate workspace must use safe DOM rendering.");
});

Deno.test("corporate campaign drafts preserve a bounded campaign brief without activating spending", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/corporate/index.html", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../customer/corporate/corporate.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/corporate.service.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/corporate-campaigns/index.ts", import.meta.url));
  if (!html.includes('name="campaignDescription"') || !html.includes('maxlength="1000"')) throw new Error("Campaign brief input is missing or unbounded.");
  if (!page.includes("campaignDescription:String(data.get") || !service.includes("campaign_description: campaignDescription")) throw new Error("Campaign brief is not sent to the trusted endpoint.");
  if (!endpoint.includes('"campaign_description"') || !endpoint.includes("campaign_description: input.description")) throw new Error("Server campaign draft does not store the campaign brief.");
  if (!page.includes("has not been approved, funded or sent")) throw new Error("Campaign draft must remain clearly non-transactional.");
});

Deno.test("corporate workspace read API authorises active membership and returns safe operational summaries", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/corporate.service.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/corporate-workspace/index.ts", import.meta.url));
  includes(service, '"corporate-workspace"', "server-authorised corporate workspace");
  includes(endpoint, "requireAuthenticatedUser", "authenticated corporate workspace");
  includes(endpoint, '.eq("member_status", "active")', "active corporate membership");
  includes(endpoint, "FINANCE_ROLES", "financial visibility roles");
  includes(endpoint, "APPROVAL_ROLES", "approval visibility roles");
  includes(endpoint, "createSignedUrl", "private logo signing");
  includes(endpoint, "recipient_status_counts", "recipient progress aggregation");
  if (/select\(["'][^"']*(recipient_name|recipient_email|recipient_phone|recipient_whatsapp)/i.test(endpoint)) {
    throw new Error("Corporate workspace summaries must not return recipient personal data.");
  }
  includes(endpoint, "logo_storage_path: _path", "private logo path is removed from the public projection");
  includes(endpoint, "return { ...safeBrand, logo_url: logoUrl }", "safe signed-logo projection");
});
