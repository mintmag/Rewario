function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Digital gift composer obtains a server quote before creating a draft", async () => {
  const script = await Deno.readTextFile("js/gift-create.js");
  const service = await Deno.readTextFile("js/services/gift.service.js");
  assert(script.includes("quoteDigitalGiftComposition"), "Customer composer must request a trusted quote.");
  assert(script.includes('route: { route: "rewario_credits", amount }'), "The current amount-based composer must explicitly identify the Credits route.");
  assert(script.includes("createDigitalGiftDraftFromQuote"), "Customer composer must create its draft from the quote.");
  assert(script.includes('const QUOTE_ID_KEY = "rewario.gift-draft-quote.v1"'), "Customer composer must persist the quote ID across retries.");
  assert(script.includes("sessionStorage.getItem(QUOTE_ID_KEY)"), "Retries must reuse the same quote with the same idempotency key.");
  assert(!script.includes("createGiftDraft(payload, key)"), "The legacy unquoted draft path must not remain in the customer submit flow.");
  assert(service.includes('"quote-digital-gift-composition"'), "Quote service must call the authenticated quote endpoint.");
  assert(service.includes('"create-digital-gift-draft-from-quote"'), "Draft service must call the atomic quote-consumption endpoint.");
});

Deno.test("Route-aware draft endpoint never trusts a client-supplied amount", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/create-digital-gift-draft-from-quote/index.ts");
  assert(endpoint.includes('hasOwnProperty.call(body, "amount")'), "Client amount must be rejected.");
  assert(endpoint.includes("minorToDecimal(quote.total_minor)"), "Draft amount must come from the server quote.");
  assert(endpoint.includes('service.rpc("create_digital_gift_draft_from_quote"'), "Gift and quote must be committed through one database function.");
  assert(endpoint.includes("quote.consumed_at !== null"), "Already-consumed quotes must be rejected.");
  assert(endpoint.includes("quote.user_id !== user.id"), "Quotes must be owned by the authenticated sender.");
  assert(endpoint.includes("priorGift.data"), "A consumed quote may only be replayed for the same gift reference.");
});

Deno.test("Digital composition schema separates purchase total from Rewario Credits value", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231020000_route_aware_digital_gift_drafts.sql");
  assert(migration.includes("purchase_total_minor BIGINT NOT NULL"), "Composition must preserve the purchase total.");
  assert(migration.includes("credits_value_minor BIGINT"), "Composition must store Credits value separately.");
  assert(migration.includes("route = 'merchant_product'"), "Merchant product route must have its own constraint branch.");
  assert(migration.includes("credits_value_minor IS NULL"), "Merchant product gifts must not receive a Credits value.");
  assert(migration.includes("quote_snapshot"), "The trusted quote must be snapshotted.");
  assert(migration.includes("FOR SHARE"), "Merchant listing and eligibility rows must be revalidated and locked at draft creation.");
});

Deno.test("Legacy value-gift payment reservation rejects merchant product compositions", async () => {
  const migration = await Deno.readTextFile("supabase/migrations/20261231020000_route_aware_digital_gift_drafts.sql");
  assert(migration.includes("This digital gift route requires its dedicated checkout and fulfilment workflow."), "Non-Credits gifts must not enter the legacy value-gift checkout.");
  assert(migration.includes("c.route <> 'rewario_credits'"), "Only Credits compositions may use legacy gift payment reservation.");
  assert(migration.includes("guard_digital_gift_route_activation"), "Non-Credits gifts must be blocked from legacy activation states.");
});

Deno.test("Quote endpoint persists the public quote ID used for one-time consumption", async () => {
  const quote = await Deno.readTextFile("supabase/functions/quote-digital-gift-composition/index.ts");
  const migration = await Deno.readTextFile("supabase/migrations/20261231020000_route_aware_digital_gift_drafts.sql");
  assert(quote.includes("quote_id: quote.quote_id"), "Quote ID must be persisted outside the JSON snapshot.");
  assert(migration.includes("digital_gift_composition_quotes_public_id_uidx"), "Public quote IDs must be unique.");
  assert(migration.includes("consumed_at = pg_catalog.clock_timestamp(), gift_id = v_gift.id"), "Quote consumption must commit with the gift.");
});

Deno.test("Digital gift draft validation requires the sender's personal message", async () => {
  const parser = await Deno.readTextFile("supabase/functions/_shared/gift-creation.ts");
  assert(parser.includes('senderMessage: string;'), "Gift draft input must model the message as required.");
  assert(parser.includes('requiredString(value, "sender_message"'), "Gift draft validation must reject an empty or missing message.");
});


Deno.test("Quoted digital gift draft preserves the ready-made card artwork and occasion heading", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/create-digital-gift-draft-from-quote/index.ts");
  const reveal = await Deno.readTextFile("supabase/functions/reveal-gift/index.ts");
  assert(endpoint.includes("category_code: categoryCode"), "The selected catalogue occasion must be snapshotted.");
  assert(endpoint.includes("occasion_title: getDigitalCardOccasionTitle(categoryCode)"), "The selected design must carry its customer-facing greeting.");
  assert(endpoint.includes("card_dedication: input.cardDedication"), "The separate recipient dedication must be snapshotted.");
  assert(reveal.includes("digital_card: createPublicDigitalCardSnapshot(gift.design_snapshot)"), "The approved catalogue artwork must reach the recipient renderer.");
  assert(reveal.includes("card_dedication:"), "The recipient dedication must be returned after successful reveal.");
});
