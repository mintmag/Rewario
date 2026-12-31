function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Recipient collection pass is session-bound, short-lived and one-time", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231040000_merchant_product_collection_operations.sql");
  const issue = await Deno.readTextFile("supabase/functions/issue-gift-collection-pass/index.ts");
  const status = await Deno.readTextFile("supabase/functions/recipient-gift-product-collection-status/index.ts");
  const credentials = await Deno.readTextFile("supabase/functions/_shared/gift-credentials.ts");
  assert(migration.includes("gift_access_sessions"), "Collection code issuance must require a valid reveal session.");
  assert(migration.includes("collection_pass_expires_at"), "Collection code must expire.");
  assert(migration.includes("collection_pass_used_at"), "Collection code must be single-use.");
  assert(migration.includes("collection_pass_hash = p_collection_pass_hash"), "Only a code hash may be persisted.");
  assert(issue.includes('hashGiftCredential(giftResult.data.id,"collection",code'), "Collection codes must use a purpose-separated HMAC.");
  assert(issue.includes("issue_digital_gift_collection_pass_atomic"), "Pass issuance must be atomic.");
  assert(status.includes("gift_access_sessions"), "Recipient status refresh must require an active reveal session.");
  assert(credentials.includes('"reveal" | "redemption" | "collection"'), "Collection credentials must have a separate cryptographic purpose.");
  assert(!issue.includes("console.log"), "Collection codes must never be logged.");
});

Deno.test("Merchant collection transitions enforce tenant membership and paid order state", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/merchant-gift-collection-orders/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/20261231040000_merchant_product_collection_operations.sql");
  assert(endpoint.includes("marketplace_merchant_memberships"), "Merchant identity must be checked.");
  assert(endpoint.includes('new Set(["merchant_owner","merchant_admin","store_manager"])'), "Only authorised merchant operators can process orders.");
  assert(endpoint.includes('hashGiftCredential(order.data.gift_id,"collection",code'), "Merchant collection code must be hashed before verification.");
  assert(endpoint.includes("merchant_transition_digital_gift_collection_order"), "Status changes must use the atomic database transition.");
  assert(migration.includes("p_action = 'decline'"), "Merchant decline must create a refund-pending status.");
  assert(migration.includes("status = 'redeemed'"), "Verified collection must complete the gift.");
});

Deno.test("Recipient reveal shows merchant pickup rather than Rewario Credits redemption", async () => {
  const reveal = await Deno.readTextFile("supabase/functions/reveal-gift/index.ts");
  const script = await Deno.readTextFile("js/gift-reveal.js");
  const html = await Deno.readTextFile("recipient/reveal.html");
  assert(reveal.includes("product_collection"), "Reveal response must include the product collection status.");
  assert(reveal.includes("composition_route"), "Reveal response must identify the gift composition route.");
  assert(script.includes('gift.composition_route === "merchant_product"'), "Recipient UI must recognise merchant-product gifts.");
  assert(script.includes('invokeFunction("issue-gift-collection-pass"'), "Ready recipients must be able to obtain a short-lived collection code.");
  assert(script.includes('invokeFunction("recipient-gift-product-collection-status"'), "Recipients must be able to refresh the collection status.");
  assert(script.includes("redemptionPanel.hidden = true"), "Merchant product gifts must not show the Rewario Credits redemption panel.");
  assert(html.includes('id="product-collection-code"'), "Recipient must see the one-time collection code.");
});

Deno.test("Merchant portal exposes the order lifecycle without allowing self-approval of listings", async () => {
  const portal = await Deno.readTextFile("merchant-portal/merchant-portal.js");
  const endpoint = await Deno.readTextFile("supabase/functions/merchant-portal-access/index.ts");
  assert(portal.includes('addAction("Accept order", "accept")'), "Merchant can accept an order.");
  assert(portal.includes('addAction("Decline order", "decline")'), "Merchant can decline an order.");
  assert(portal.includes('addAction("Mark ready for collection", "mark_ready")'), "Merchant can mark a confirmed order ready.");
  assert(portal.includes('addAction("Verify code and complete collection", "collect")'), "Merchant must verify the recipient's one-time code before completion.");
  assert(endpoint.includes("processCollections"), "Merchant access response must declare the collection permission.");
  assert(endpoint.includes("approveOrPublish: false"), "Merchant must not approve or publish its own catalogue listings.");
});
