function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Merchant decline creates a capability-aware refund request", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231050000_merchant_product_refund_review.sql");
  assert(migration.includes("supports_refunds THEN 'pending' ELSE 'manual_review'"), "Refund requests must respect the provider's refund capability flag.");
  assert(migration.includes("create_digital_gift_product_refund_request_on_decline"), "A merchant decline must create the refund request in the same transaction.");
  assert(migration.includes("request_reference"), "Refund requests must have a stable provider-facing reference.");
  assert(migration.includes("RWREF-"), "The refund reference must use a Rewario namespace.");
});

Deno.test("Only permitted administrators can reconcile refunds and completion requires external evidence", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/admin-digital-gift-product-refunds/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/20261231050000_merchant_product_refund_review.sql");
  assert(endpoint.includes('requirePermission(user.id,"manage_payment_integrations"'), "Refund review must require the global payment integration permission.");
  assert(endpoint.includes("admin_transition_digital_gift_product_refund"), "Refund status changes must use the atomic database RPC.");
  assert(endpoint.includes('["mark_submitted","mark_processing","confirm_processed","mark_failed","return_to_review"]'), "Refund actions must be explicitly enumerated.");
  assert(endpoint.includes('"confirm_processed"'), "Refund completion must be an explicit administrator action.");
  assert(migration.includes("p_action='confirm_processed'"), "Only the explicit processed action can reconcile the payment.");
  assert(migration.includes("external_refund_reference"), "The refund must retain an external provider evidence reference.");
  assert(migration.includes("p_confirmed_amount_minor IS DISTINCT FROM v_request.amount_minor"), "Refund completion must match the exact requested amount.");
  assert(endpoint.includes("p_confirmed_amount_minor"), "The admin endpoint must pass the provider-confirmed amount.");
  assert(migration.includes("status='refunded'"), "A completed refund must reconcile the gift and collection order.");
  assert(migration.includes("public.create_gift_reveal_session"), "The recipient must retain a read-only reveal path after a refund.");
  assert(migration.includes("'refunded'"), "Refunded gifts must remain revealable for status visibility.");
});

Deno.test("Admin payment page exposes the refund review queue without claiming submitted means refunded", async () => {
  const html = await Deno.readTextFile("admin/payments/index.html");
  const script = await Deno.readTextFile("admin/payments/providers.js");
  const recipientScript = await Deno.readTextFile("js/gift-reveal.js");
  assert(html.includes('id="refund-request-list"'), "The payment admin page must display the refund queue.");
  assert(script.includes("admin-digital-gift-product-refunds"), "The refund queue must use its permission-protected endpoint.");
  assert(script.includes("Confirm refund processed"), "The admin must explicitly confirm completed provider refunds.");
  assert(script.includes("confirmedAmountMinor"), "The admin must enter the provider-confirmed amount before completion.");
  assert(recipientScript.includes('state === "refunded"'), "The recipient must see when the refund is complete.");
  assert(script.includes("Confirm completion only after evidence") || script.includes("provider dashboard"), "The UI must not equate submission with a completed refund.");
});
