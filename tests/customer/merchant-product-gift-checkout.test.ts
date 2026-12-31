function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Merchant-product payment confirmation routes to collection orders, not Credits issuance", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231030000_merchant_product_digital_gift_collection_checkout.sql");
  const verify = await Deno.readTextFile("supabase/functions/verify-payment/index.ts");
  const paystack = await Deno.readTextFile("supabase/functions/paystack-webhook/index.ts");
  const flutterwave = await Deno.readTextFile("supabase/functions/flutterwave-webhook/index.ts");

  assert(migration.includes("digital_gift_product_collection_orders"), "A dedicated merchant collection order table is required.");
  assert(migration.includes("merchant_attention_required"), "A paid order whose listing changed must be routed for merchant attention, not marked available.");
  assert(migration.includes("funded',FALSE"), "Merchant product confirmation must explicitly report that no Credits were issued.");
  assert(migration.includes("private.merchant_gift_listing_is_current"), "The listing must be revalidated before payment reservation.");
  const confirmation = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION private.confirm_merchant_product_gift_payment"), migration.indexOf("REVOKE ALL ON FUNCTION private.confirm_merchant_product_gift_payment"));
  assert(!confirmation.includes("gift_value_ledger_entries"), "Merchant product payment confirmation must not post a Credits ledger entry.");
  assert(verify.includes("confirm_paystack_merchant_product_gift_payment"), "Customer verification must use the merchant-product Paystack confirmation RPC.");
  assert(verify.includes("confirm_flutterwave_merchant_product_gift_payment"), "Customer verification must use the merchant-product Flutterwave confirmation RPC.");
  assert(paystack.includes("confirm_paystack_merchant_product_gift_payment"), "Paystack webhooks must use the merchant-product confirmation RPC.");
  assert(flutterwave.includes("confirm_flutterwave_merchant_product_gift_payment"), "Flutterwave webhooks must use the merchant-product confirmation RPC.");
});

Deno.test("Merchant product gifts activate only against a matching collection order", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231030000_merchant_product_digital_gift_collection_checkout.sql");
  assert(migration.includes("o.payment_transaction_id = v_payment.id"), "Collection order must be bound to the exact successful payment.");
  assert(migration.includes("o.status IN (\n            'awaiting_merchant_confirmation'"), "Activation must check the merchant order's lifecycle state.");
  assert(migration.includes("Paid Credits gift is missing its matching value-issuance ledger entry."), "The existing Credits ledger requirement must remain for Credits gifts.");
  assert(migration.includes("Merchant product gifts must not issue Rewario Credits."), "The product route must reject accidental Credits issuance.");
});
