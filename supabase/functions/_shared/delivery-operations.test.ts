Deno.test("delivery operations workspace is private and uses a permission-protected read-only endpoint", async () => {
  const [html, script, endpoint, config] = await Promise.all([
    Deno.readTextFile(new URL("../../../admin/delivery/index.html", import.meta.url)),
    Deno.readTextFile(new URL("../../../admin/delivery/delivery.js", import.meta.url)),
    Deno.readTextFile(new URL("../../../supabase/functions/admin-delivery-operations/index.ts", import.meta.url)),
    Deno.readTextFile(new URL("../../../supabase/config.toml", import.meta.url)),
  ]);
  if (!html.includes('content="noindex,nofollow,noarchive"')) throw new Error("Delivery operations must remain private.");
  if (!html.includes('src="/admin/delivery/delivery.js"')) throw new Error("Delivery workspace entry point is missing.");
  if (!script.includes('"/functions/v1/admin-delivery-operations?"')) throw new Error("Delivery workspace must use its server endpoint.");
  if (!endpoint.includes('"manage_delivery"')) throw new Error("Delivery endpoint must enforce manage_delivery.");
  if (!endpoint.includes('"surprise_fulfilments"')) throw new Error("Delivery endpoint must read fulfilment records.");
  if (!endpoint.includes("carrier_tracking_reference")) throw new Error("Delivery endpoint must include parcel tracking references.");
  if (endpoint.includes("recipient_contact_snapshot") || endpoint.includes("recipient_address_snapshot") || endpoint.includes("internal_notes")) throw new Error("Delivery endpoint must not expose private recipient or internal note fields.");
  if (!config.includes("[functions.admin-delivery-operations]\nverify_jwt = true")) throw new Error("Delivery endpoint must require JWT verification.");
});
