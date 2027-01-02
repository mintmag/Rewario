function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Send Gift page progressively displays its composer and customer navigation", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  assert(html.includes('id="gift-form-panel" class="gift-form-card"'), "Gift composer should be visible in the initial HTML.");
  assert(!html.includes('id="gift-form-panel" class="gift-form-card" hidden'), "Gift composer must not depend on JavaScript to become visible.");
  for (const href of ["/", "/customer/dashboard.html", "/customer/marketplace/index.html", "/customer/surprises/index.html", "/customer/support/help.html"]) {
    assert(html.includes('href="' + href + '"'), "Missing customer navigation destination: " + href);
  }
});

Deno.test("Send Gift page provides an optional message field for Message Studio", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  assert(html.includes('id="sender_message" name="sender_message"'), "Message Studio target field is missing.");
  assert(!/<textarea[^>]*id="sender_message"[^>]*required/.test(html), "Personal message must not be required.");
  assert(!script.includes('if (!message) throw new Error("Write a personal message for the recipient.")'), "Client validation still requires a written message.");
  assert(script.includes("...(message ? { sender_message: message } : {})"), "Blank messages should be omitted from the draft request.");
});

Deno.test("Send Gift page fails visibly and safely when an optional enhancement is unavailable", async () => {
  const script = await Deno.readTextFile("js/message-studio.js");
  assert(script.includes("A missing optional enhancement must never prevent the entire gift page"), "Message Studio must fail soft.");
  const page = await Deno.readTextFile("js/gift-create.js");
  assert(page.includes("We couldn't verify your sign-in"), "Authentication failure should provide a visible recovery message.");
  assert(!page.includes('if (formPanel) formPanel.hidden = true;\n  announce("Please sign in before creating a gift."'), "Authentication failure must not silently hide the page.");
});

Deno.test("Gift draft contract and database migration support optional written messages", async () => {
  const contract = await Deno.readTextFile("supabase/functions/_shared/gift-creation.ts");
  const endpoint = await Deno.readTextFile("supabase/functions/create-gift/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/110_optional_gift_message.sql");
  assert(contract.includes("senderMessage?: string;"), "Gift message must be optional in the draft contract.");
  assert(contract.includes('optionalString(value, "sender_message"'), "Gift message must be parsed as optional.");
  assert(endpoint.includes("sender_message: input.senderMessage ?? null"), "Missing messages must be stored as NULL.");
  assert(migration.includes("ALTER COLUMN sender_message DROP NOT NULL"), "Database column must allow a missing message.");
});

Deno.test("Gift draft requires at least one recipient delivery destination", async () => {
  const script = await Deno.readTextFile("js/gift-create.js");
  const contract = await Deno.readTextFile("supabase/functions/_shared/gift-creation.ts");
  assert(script.includes("Add at least one recipient delivery destination"), "Client must require a recipient destination.");
  assert(contract.includes("Recipient delivery details are required."), "Server must enforce recipient delivery details.");
});


Deno.test("Customer mobile journey keeps consent text aligned with compact checkbox controls", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const css = await Deno.readTextFile("css/customer-journey-ux.css");
  assert(html.includes('href="/css/customer-journey-ux.css"'), "Send Gift page must load the customer journey fixes.");
  assert(css.includes(".gift-form-card .consent-row input[type=\"checkbox\"]"), "Consent checkboxes need a dedicated compact touch-control rule.");
  assert(css.includes("flex:0 0 18px"), "Consent checkboxes must not stretch with the text.");
  assert(css.includes("overflow-wrap:anywhere"), "Long consent copy must wrap inside its own row.");
});

Deno.test("Personal gift composer restores the complete Rewario Signature envelope and corporate route", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  assert(html.includes('src="/assets/images/brand/signature-envelope.svg"'), "The full Rewario Signature envelope artwork must be visible, not only the wax seal.");
  assert(html.includes('href="/customer/corporate/"'), "Personal gift creation must clearly direct organisations to the separate corporate workspace.");
  assert(!html.includes('href="/customer/card-studio/" target="_blank"'), "Card Studio must not open an unwanted new browser tab.");
});

Deno.test("Recipient reveal uses a restrained envelope size on mobile", async () => {
  const html = await Deno.readTextFile("recipient/reveal.html");
  const css = await Deno.readTextFile("css/customer-journey-ux.css");
  assert(html.includes('href="/css/customer-journey-ux.css"'), "Recipient reveal page must load responsive layout rules.");
  assert(css.includes("width:min(100%,230px)"), "Initial recipient envelope artwork must have a controlled desktop width.");
  assert(css.includes("width:min(100%,175px)"), "Initial recipient envelope artwork must remain compact on mobile.");
});

Deno.test("Card Studio navigation stays in the current mobile browsing context", async () => {
  const html = await Deno.readTextFile("customer/card-studio/index.html");
  assert(html.includes('href="/css/customer-journey-ux.css"'), "Card Studio must use the shared responsive journey rules.");
  assert(!html.includes('target="_blank"'), "Card Studio must not force a new tab.");
});


Deno.test("Ready-made cards are the first design path and Card Studio is optional", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const catalogue = html.indexOf('id="digital-card-catalogue"');
  const valueField = html.indexOf('id="amount"');
  const concierge = html.indexOf('class="rewario-concierge"');
  const corporate = html.indexOf('class="corporate-gifting-direction"');
  assert(catalogue >= 0 && corporate > catalogue && concierge > corporate && valueField > catalogue, "Ready-made cards must lead the personal journey before corporate routing, concierge and gift value entry.");
  assert(html.includes('placeholder="Type an occasion, e.g. birthday, or search a style…"'), "Catalogue search must guide customers to type an occasion such as birthday.");
  assert(html.includes("No artwork creation or design description is required."), "The default flow must not require custom artwork creation.");
  assert(html.includes("Optional: open Rewario Card Studio"), "Card Studio must be clearly secondary and optional.");
  assert(html.includes('href="#digital-card-catalogue">Ready-made Cards</a>'), "Primary gift navigation must point to the ready-made catalogue.");
});


Deno.test("Ready-made catalogue keeps hidden controls hidden before a design is selected", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const css = await Deno.readTextFile("css/digital-card-catalogue.css");
  assert(html.includes('id="digital-card-load-more" class="button button-secondary" type="button" hidden'), "Show-more control must start hidden.");
  assert(html.includes('id="digital-card-clear-selection" class="button button-secondary" type="button" hidden'), "Clear-selection control must start hidden.");
  assert(css.includes(".digital-card-catalogue [hidden]{display:none!important}"), "Catalogue styles must not override native hidden state.");
});


Deno.test("Gift navigation wraps on small screens instead of hiding destinations in horizontal scroll", async () => {
  const css = await Deno.readTextFile("css/customer-journey-ux.css");
  assert(css.includes(".gift-page-nav{width:100%;justify-content:flex-start;overflow:visible;flex-wrap:wrap;row-gap:.15rem}"), "Mobile gift navigation must wrap and expose all destinations.");
});


Deno.test("recipient gift card uses browser-level screenshot and print deterrence", async () => {
  const html = await Deno.readTextFile("recipient/reveal.html");
  const css = await Deno.readTextFile("css/protected-gift-card.css");
  const script = await Deno.readTextFile("js/gift-reveal.js");
  assert(html.includes('data-protected-card="true"'), "Recipient card should be marked as protected.");
  assert(html.includes("/css/protected-gift-card.css"), "Protection stylesheet should load on the reveal page.");
  assert(css.includes("@media print") && css.includes("user-select:none"), "Protected card should discourage browser printing and copying.");
  assert(script.includes('"contextmenu", "dragstart", "copy", "cut"'), "Copy and context-menu deterrence is missing.");
  assert(script.includes('event.key.toLowerCase() === "p"'), "Keyboard print deterrence is missing.");
  assert(script.includes('document.visibilityState === "hidden"'), "Card should obscure when the page is backgrounded.");
});


Deno.test("Saved digital gift drafts continue through idempotent secure provider checkout", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  const returnScript = await Deno.readTextFile("js/payment-return.js");
  assert(html.includes('id="pending-gift-checkout"'), "The saved gift panel must offer secure checkout.");
  assert(html.includes("Continue to secure checkout"), "The checkout action must be clearly labelled.");
  assert(script.includes('import { createGiftPayment, newPaymentIdempotencyKey } from "./services/payment.service.js";'), "The gift page must use the shared payment service.");
  const persistKey = script.indexOf("writePending({ ...pending, paymentIdempotencyKey: idempotencyKey });");
  const request = script.indexOf("await createGiftPayment({", persistKey);
  assert(persistKey >= 0 && request > persistKey, "Persist the same payment idempotency key before the network request.");
  assert(script.includes("paymentTransactionId: checkout.payment_transaction_id"), "The provider payment transaction must be retained for return verification.");
  assert(script.includes("globalThis.location.assign(checkout.checkout_url)"), "Only the validated provider checkout URL should be opened.");
  assert(returnScript.includes("verifyGiftPayment(pending.paymentTransactionId)"), "The return page must verify the server-recorded payment transaction.");
  assert(returnScript.includes('sessionStorage.removeItem(PENDING_KEY)'), "The pending checkout state must be cleared only after successful activation.");
});


Deno.test("Payment return page keeps valid markup for the secure verification flow", async () => {
  const html = await Deno.readTextFile("customer/gifts/payment-return.html");
  assert(!html.includes("\\n"), "Payment return markup must not contain literal escaped newline sequences.");
  assert(html.includes('id="payment-return-status"'), "The payment return page must expose a live verification status.");
  assert(html.includes('id="verify-payment-again"'), "The sender must be able to retry server-side payment verification.");
  assert(html.includes('src="/js/payment-return.js"'), "The payment return page must load its verification controller.");
});


Deno.test("digital gift form stores a separate optional dedication for the recipient-side panel", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  const contract = await Deno.readTextFile("supabase/functions/_shared/gift-creation.ts");
  const create = await Deno.readTextFile("supabase/functions/create-gift/index.ts");
  const quotedDraft = await Deno.readTextFile("supabase/functions/create-digital-gift-draft-from-quote/index.ts");
  assert(html.includes('id="card_dedication"'), "The optional dedication field must be visible.");
  assert(script.includes('optional(data, "card_dedication")'), "The client must submit the dedication separately from the sender message.");
  assert(contract.includes('"card_dedication"'), "The server must allow-list the dedication field.");
  assert(create.includes('card_dedication: input.cardDedication ?? null'), "The dedication must be persisted in the gift design snapshot.");
  assert(quotedDraft.includes('card_dedication: input.cardDedication'), "The quote-based production draft path must persist the dedication too.");
});
