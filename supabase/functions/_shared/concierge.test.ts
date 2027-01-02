import { buildConciergeAdvice, parseConciergeInput, type ConciergeInventory } from "./concierge.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertThrows(operation: () => unknown, message: string): void {
  let thrown = false;
  try { operation(); } catch { thrown = true; }
  assert(thrown, message);
}

const emptyInventory: ConciergeInventory = {
  publishedMarketplaceProducts: 0,
  publishedPhysicalCardDesigns: 0,
  availablePhysicalPrintOptions: 0,
  availablePhysicalPackagingOptions: 0,
};

Deno.test("digital Concierge preserves the Rewario Credit open-choice model", () => {
  const input = parseConciergeInput({
    mode: "digital_gift",
    budget_naira: 25000,
    occasion: "Birthday",
    recipient_interests: ["books", "music"],
    priority: "flexibility",
  });
  const advice = buildConciergeAdvice(input, emptyInventory);
  assert(advice.mode === "digital_gift", "Digital gift mode must be retained.");
  assert(advice.recommendations[0].title.includes("Rewario Credit"), "Digital advice must centre Rewario Credit.");
  assert(advice.recommendations.every((item) => !/select.*airtime|choose.*voucher/i.test(item.title)), "Concierge must not choose a redemption item.");
  assert(advice.budget.amountNaira === 25000, "Budget must be preserved.");
  assert(advice.advisoryOnly === true, "Advice must be non-transactional.");
  assert(advice.recommendations.some((item) => item.title.includes("interests")), "Recipient interests must influence digital advice without restricting redemption.");
});

Deno.test("physical Concierge never invents items or production options", () => {
  const input = parseConciergeInput({ mode: "physical_surprise", budget_naira: 50000, state: "Kano", city: "Kano" });
  const advice = buildConciergeAdvice(input, emptyInventory);
  assert(advice.recommendations.some((item) => item.title.includes("Wait for confirmed")), "Empty catalogue must produce a safe wait recommendation.");
  assert(advice.limitations.some((item) => item.includes("No published marketplace products")), "Missing products must be disclosed.");
  assert(advice.limitations.some((item) => item.includes("production-ready print option")), "Missing print options must be disclosed.");
  assert(!JSON.stringify(advice).includes("supplier"), "Customer advice must not expose supplier details.");
});

Deno.test("physical Concierge only mentions catalogued products and options", () => {
  const input = parseConciergeInput({ mode: "physical_surprise", priority: "presentation" });
  const inventory = {
    publishedMarketplaceProducts: 3,
    publishedPhysicalCardDesigns: 2,
    availablePhysicalPrintOptions: 4,
    availablePhysicalPackagingOptions: 1,
  };
  const advice = buildConciergeAdvice(input, inventory);
  assert(advice.recommendations.some((item) => item.title.includes("physical card")), "Published physical card options may be recommended.");
  assert(advice.recommendations.some((item) => item.title.includes("marketplace products separately")), "Only published marketplace inventory may be described.");
  assert(advice.catalogue.availablePhysicalPrintOptions === 4, "Catalogue counts must be retained.");
  const interestAdvice = buildConciergeAdvice(parseConciergeInput({ mode: "physical_surprise", recipient_interests: ["books", "football"] }), inventory);
  assert(interestAdvice.recommendations.some((item) => item.title.includes("interests")), "Recipient interests must guide physical catalogue browsing.");
  assert(interestAdvice.recommendations.some((item) => JSON.stringify(item).includes("not verified individual product matches")), "The Concierge must disclose that individual product matches are not verified.");
});

Deno.test("Concierge interprets plain-language gifting descriptions conservatively", () => {
  const input = parseConciergeInput({
    mode: "digital_gift",
    request_text: "I want a heartfelt birthday gift for my sister who loves books and music. Let her choose.",
  });
  assert(input.occasion === "Birthday", "Birthday intent should be recognised.");
  assert(input.relationship === "my sister", "Relationship wording should be recognised.");
  assert(input.priority === "flexibility", "Recipient-choice intent should be recognised.");
  assert(input.recipientInterests.includes("books") && input.recipientInterests.includes("music"), "Known interests should be extracted.");
  const advice = buildConciergeAdvice(input, emptyInventory);
  assert(advice.summary.includes("heartfelt birthday gift"), "The response should acknowledge the original description.");
  assert(advice.advisoryOnly === true, "Natural-language interpretation must remain advisory.");
  assertThrows(() => parseConciergeInput({ mode: "digital_gift", request_text: "x".repeat(501) }), "Long descriptions must be rejected.");
});

Deno.test("Concierge rejects unknown fields, unsupported modes and out-of-range budgets", () => {
  assertThrows(() => parseConciergeInput({ mode: "digital_gift", product_id: "invented" }), "Unknown fields must be rejected.");
  assertThrows(() => parseConciergeInput({ mode: "travel" }), "Unsupported modes must be rejected.");
  assertThrows(() => parseConciergeInput({ mode: "digital_gift", budget_naira: 0 }), "Zero-value budgets must be rejected.");
  assertThrows(() => parseConciergeInput({ mode: "digital_gift", budget_naira: "not-a-number" }), "Malformed budgets must be rejected.");
});
