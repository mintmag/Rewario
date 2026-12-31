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


Deno.test("Send Gift page integrates the searchable finished-card catalogue", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  const service = await Deno.readTextFile("js/services/gift.service.js");
  assert(html.includes('data-gift-card-catalogue'), "The finished card catalogue must be part of gift creation.");
  assert(html.includes('id="gift-card-search"'), "Customers need a card search field.");
  assert(html.includes('id="gift-card-category"'), "Customers need occasion filtering.");
  assert(html.includes('id="gift-card-grid"'), "The customer card grid is missing.");
  assert(script.includes("listGiftCardCatalogue"), "Gift creation must load the live card catalogue.");
  assert(script.includes("card_design_id: selectedCatalogueDesignId"), "Selected catalogue card ID must be submitted with the gift.");
  assert(service.includes('functions.invoke("list-gift-card-catalogue"'), "The card catalogue service must call the authenticated endpoint.");
});


Deno.test("empty finished-card collection offers the built-in Card Studio without inventing catalogue designs", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/gift-create.js");
  assert(html.includes('id="gift-card-studio-empty"'), "An empty catalogue must provide a useful next step.");
  assert(html.includes('href="/customer/card-studio/"'), "Customers must be able to open the in-house Card Studio.");
  assert(script.includes("cardStudioEmpty.hidden = catalogueHasDesigns"), "The Card Studio fallback must appear only when the published catalogue has no designs.");
});
