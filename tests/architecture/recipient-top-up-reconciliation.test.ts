import { assert, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("recipient top-up recovery authenticates an internal secret and bounds each sweep", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/reconcile-recipient-redemption-top-up-payments/index.ts", import.meta.url));
  assertStringIncludes(source, 'REDEMPTION_TOP_UP_RECONCILIATION_SECRET');
  assertStringIncludes(source, 'x-rewario-reconciliation-secret');
  assertStringIncludes(source, 'MIN_AGE_MINUTES=30');
  assertStringIncludes(source, 'BATCH_LIMIT=25');
  assertStringIncludes(source, '.eq("payment_purpose","redemption_top_up")');
  assertStringIncludes(source, '.in("status",["pending","processing"])');
  assertStringIncludes(source, 'is_payment_checkout_initialized');
  assertStringIncludes(source, 'held_provider_nonterminal');
  assertStringIncludes(source, 'held_provider_verification_unavailable');
  assert(!source.includes('status="failed"'));
});

Deno.test("recipient top-up recovery only releases reservations after verified terminal provider failure", async () => {
  const source = await Deno.readTextFile(new URL("../../supabase/functions/reconcile-recipient-redemption-top-up-payments/index.ts", import.meta.url));
  assertStringIncludes(source, '["failed","cancelled","canceled","expired"]');
  assertStringIncludes(source, 'fail_paystack_redemption_top_up_payment');
  assertStringIncludes(source, 'fail_flutterwave_redemption_top_up_payment');
  assertStringIncludes(source, 'confirm_paystack_redemption_top_up_payment');
  assertStringIncludes(source, 'confirm_flutterwave_redemption_top_up_payment');
  assertStringIncludes(source, 'amountMinor!==BigInt(String(payment.amount_minor))');
  assertStringIncludes(source, 'email?.trim().toLowerCase()!==payment.customer_email.trim().toLowerCase()');
});
