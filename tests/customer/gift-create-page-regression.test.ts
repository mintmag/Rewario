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


Deno.test("Send Gift page uses state-wide redemption eligibility and optional town metadata", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  assert(html.includes('name="recipient_state"'), "Recipient state is required for redemption coverage.");
  assert(html.includes('name="recipient_city"'), "Optional town metadata field should remain available.");
  assert(!/name="recipient_city"[^>]*required/.test(html), "Recipient town must not be a customer-facing activation gate.");
  assert(html.includes('id="gift-check-redemption-coverage"'), "Sender must be able to check merchant availability.");
  assert(script.includes("await checkGiftRedemptionCoverage"), "Gift submission must revalidate recipient coverage.");
  assert(script.includes("The recipient may also redeem through any other eligible Rewario merchant or partner location in the network."), "Coverage notice must explain network-wide redemption.");
  assert(script.includes("recipient_location_acknowledged: locationAck?.checked === true"), "Legacy acknowledgement data remains backward compatible.");
  assert(!script.includes("Acknowledgement is required to continue."), "Local city acknowledgement must not block a statewide gift.");
});
