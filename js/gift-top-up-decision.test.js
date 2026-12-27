const endpoint = await Deno.readTextFile(new URL("../supabase/functions/decide-recipient-redemption-top-up/index.ts", import.meta.url));
const migration = await Deno.readTextFile(new URL("../supabase/migrations/20261226210000_recipient_redemption_top_up_recipient_decisions.sql", import.meta.url));

Deno.test("recipient approval is authenticated and bound to the active redemption session", () => {
  for (const fragment of ["requireAuthenticatedUser", "p_recipient_user_id: user.id", "p_access_token_hash: accessTokenHash"]) {
    if (!endpoint.includes(fragment)) throw new Error("Missing recipient identity/session binding: " + fragment);
  }
  for (const fragment of ["session_scope = 'redemption'", "session_status = 'active'", "recipient_user_id = p_recipient_user_id", "authorization_session_id"]) {
    if (!migration.includes(fragment)) throw new Error("Missing database session binding: " + fragment);
  }
});

Deno.test("approval stores the exact server-built terms and requires a distinct approve action", () => {
  for (const fragment of ["'item', v_quote.item_snapshot", "'item_price_minor'", "'gift_contribution_minor'", "'shortfall_minor'", "'consent_text'", "p_approval_terms_snapshot IS DISTINCT FROM v_terms", "recipient_approved_user_id = p_recipient_user_id"]) {
    if (!migration.includes(fragment)) throw new Error("Missing immutable consent safeguard: " + fragment);
  }
  if (!endpoint.includes('["preview", "approve", "decline"]')) throw new Error("Recipient must choose a distinct explicit decision.");
});

Deno.test("approval and decline never initiate checkout or reserve redemption", () => {
  for (const fragment of ["checkout_enabled',FALSE", "payment_taken',FALSE", "redemption_reserved',FALSE"]) {
    if (!migration.includes(fragment)) throw new Error("Approval must remain payment-free: " + fragment);
  }
  for (const fragment of ["No payment has been taken", "no redemption has been reserved", "checkout is not enabled yet"]) {
    if (!endpoint.toLowerCase().includes(fragment.toLowerCase())) throw new Error("Recipient-facing disclosure is missing: " + fragment);
  }
});


Deno.test("shortfall quote and consent require a verified recipient email", async () => {
  const quote = await Deno.readTextFile(new URL("../supabase/functions/create-recipient-redemption-top-up-quote/index.ts", import.meta.url));
  for (const source of [endpoint, quote]) {
    if (!source.includes("user.email_confirmed_at") || !source.includes("RECIPIENT_EMAIL_VERIFICATION_REQUIRED")) {
      throw new Error("A recipient must verify their account email before shortfall approval.");
    }
  }
});

Deno.test("recipient reveal page presents a clear exact-terms review and explicit approve/decline controls", async () => {
  const page = await Deno.readTextFile(new URL("../recipient/reveal.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../js/gift-reveal.js", import.meta.url));
  for (const id of ["recipient-top-up-quote-panel", "recipient-top-up-quote-details", "approve-recipient-top-up", "decline-recipient-top-up"]) {
    if (!page.includes('id="' + id + '"')) throw new Error("Missing recipient quote UI control: " + id);
  }
  for (const fragment of ["create-recipient-redemption-top-up-quote", "decide-recipient-redemption-top-up", "decision: \"approve\"", "decision: \"decline\""]) {
    if (!script.includes(fragment)) throw new Error("Missing recipient quote UI action: " + fragment);
  }
  if (!script.includes('option.option_code !== "merchant_voucher_ng"')) {
    throw new Error("Shortfall quote UI must remain restricted to supported merchant product listings.");
  }
});


Deno.test("recipient top-up payment is bound to recipient, approved quote and exact shortfall", async () => {
  const endpoint = await Deno.readTextFile(new URL("../supabase/functions/create-recipient-redemption-top-up-payment/index.ts", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../supabase/migrations/20261226230000_recipient_redemption_top_up_payment_reservation.sql", import.meta.url));
  for (const fragment of ["requireAuthenticatedUser", "p_recipient_user_id:user.id", "p_quote_id:quoteId", "String(payment.amount_minor)!==String(quote.shortfall_minor)", "payment.user_id!==user.id"]) {
    if (!endpoint.includes(fragment)) throw new Error("Missing recipient payment identity check: " + fragment);
  }
  for (const fragment of ["v_quote.recipient_approved_user_id IS DISTINCT FROM p_recipient_user_id", "v_quote.shortfall_minor", "'redemption_top_up'", "'gift_redemption_top_up'", "checkout_enabled"]) {
    if (!migration.includes(fragment)) throw new Error("Missing approved quote payment invariant: " + fragment);
  }
});

Deno.test("recipient top-up checkout fails closed while provider webhook settlement is not released", async () => {
  const endpoint = await Deno.readTextFile(new URL("../supabase/functions/create-recipient-redemption-top-up-payment/index.ts", import.meta.url));
  const migration = await Deno.readTextFile(new URL("../supabase/migrations/20261226230000_recipient_redemption_top_up_payment_reservation.sql", import.meta.url));
  if (!endpoint.includes("quote.checkout_enabled!==true")) throw new Error("Checkout endpoint must enforce the database feature switch.");
  if (!endpoint.includes("No payment has been started")) throw new Error("Disabled checkout must clearly disclose no payment was started.");
  if (!migration.includes("IF COALESCE(v_enabled,FALSE) IS NOT TRUE")) throw new Error("Payment reservation RPC must enforce the disabled database switch.");
});
