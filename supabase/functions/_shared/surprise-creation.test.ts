import { parseSurpriseCardOrderInput } from "./surprise-creation.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
function assertThrows(fn: () => unknown, fragment: string): void {
  try { fn(); } catch (error) {
    if (error instanceof Error && error.message.includes(fragment)) return;
    throw error;
  }
  throw new Error("Expected validation error: " + fragment);
}
const valid = {
  order_type: "card_only",
  recipient_name: "Ada",
  recipient_phone: "+2348012345678",
  delivery_state: "Plateau",
  delivery_city: "Jos",
  delivery_address: "12 Example Street",
  card_message: "A heartfelt message.",
};

Deno.test("accepts a personalized card-only surprise without a physical product", () => {
  const result = parseSurpriseCardOrderInput(valid, Date.parse("2026-12-19T10:00:00Z"));
  assert(result.orderType === "card_only", "Expected card-only order.");
  assert(result.preserveSurprise, "Surprise should be preserved by default.");
  assert(result.recipientContactPreference === "no_advance_call", "No call is the safe default.");
});

Deno.test("normalizes optional contact details and explicit privacy preferences", () => {
  const result = parseSurpriseCardOrderInput({
    ...valid,
    recipient_email: "ADA@example.com",
    recipient_whatsapp: "+2348098765432",
    recipient_contact_preference: "discreet_availability_call",
    recipient_contact_authorised: true,
    preserve_surprise: false,
    reveal_sender_identity: false,
  });
  assert(result.recipientEmail === "ada@example.com", "Email should be normalized.");
  assert(result.recipientContactAuthorised, "Explicit consent should be retained.");
  assert(!result.preserveSurprise && !result.revealSenderIdentity, "Privacy choices should be retained.");
});

Deno.test("accepts a physical card with an approved merchant listing reference", () => {
  const result = parseSurpriseCardOrderInput({
    ...valid,
    order_type: "product_plus_card",
    product_listing_id: "123e4567-e89b-42d3-a456-426614174001",
    product_quantity: 2,
  });
  assert(result.orderType === "product_plus_card", "Expected product-plus-card order.");
  assert(result.productListingId === "123e4567-e89b-42d3-a456-426614174001", "Merchant listing should be retained.");
  assert(result.productQuantity === 2, "Product quantity should be retained.");
});

Deno.test("rejects product-only Surprise orders and untrusted product fields", () => {
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, order_type: "product_only" }), "must contain a card");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, product_id: "untrusted" }), "unsupported properties");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, product_listing_id: "not-a-uuid" }), "Invalid identifier");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, product_quantity: 0 }), "quantity between 1 and 10");
});

Deno.test("requires explicit recipient consent for pre-delivery calls", () => {
  assertThrows(() => parseSurpriseCardOrderInput({
    ...valid,
    recipient_contact_preference: "delivery_coordination_call",
  }), "explicit authorisation");
});

Deno.test("rejects malformed recipient, address, message and date inputs", () => {
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, recipient_phone: "08012345678" }), "telephone");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, delivery_address: " " }), "too short");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, card_message: "" }), "too short");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, preferred_delivery_date: "2026-12-25" }), "unsupported properties");
});

Deno.test("does not accept a client-selected order status, price or sender identity", () => {
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, order_status: "paid" }), "unsupported properties");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, total_amount_minor: 1 }), "unsupported properties");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, sender_user_id: "attacker" }), "unsupported properties");
});

Deno.test("accepts only a valid optional physical print-option UUID", () => {
  const result = parseSurpriseCardOrderInput({
    ...valid,
    print_option_id: "123e4567-e89b-42d3-a456-426614174000",
  });
  assert(result.printOptionId === "123e4567-e89b-42d3-a456-426614174000", "Print option ID should be retained.");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, print_option_id: "not-a-uuid" }), "Invalid identifier");
});

Deno.test("physical surprise order accepts a validated Card Studio design snapshot", () => {
  const base = {
    order_type: "card_only", recipient_name: "Ada", recipient_phone: "+2348012345678",
    delivery_state: "Lagos", delivery_city: "Ikeja", delivery_address: "12 Example Street",
    card_message: "A thoughtful surprise", recipient_contact_preference: "no_advance_call",
    card_design: { theme:"romantic", palette:"crimson", elements:["rose","heart"],
      heart_placement:"upper-right", heart_count:3, rose_count:2, rose_scale:1.1 },
  };
  const parsed = parseSurpriseCardOrderInput(base);
  if (parsed.cardDesign?.palette !== "crimson" || parsed.cardDesign.heartCount !== 3) {
    throw new Error("Physical card design was not retained.");
  }
});


Deno.test("physical card order retains independent flower placement", () => {
  const parsed = parseSurpriseCardOrderInput({
    ...valid,
    card_design: {
      theme:"romantic", palette:"crimson", elements:["tulip","heart"],
      heart_placement:"upper-right", flower_placement:"lower-left",
      heart_count:2, rose_count:2, rose_scale:1,
    },
  });
  if (parsed.cardDesign?.flowerPlacement !== "lower-left" || parsed.cardDesign.heartPlacement !== "upper-right") {
    throw new Error("Physical card flower placement was not retained independently.");
  }
});


Deno.test("physical Surprise accepts a separate optional recipient dedication", () => {
  const result = parseSurpriseCardOrderInput({
    ...valid,
    card_dedication: "A small reminder of how special you are.",
  });
  assert(result.cardDedication === "A small reminder of how special you are.", "Physical card dedication was not retained.");
  assertThrows(() => parseSurpriseCardOrderInput({
    ...valid,
    card_dedication: "x".repeat(501),
  }), "too long");
});


Deno.test("physical card message is capped to the two-panel print-safe layout", () => {
  assertThrows(() => parseSurpriseCardOrderInput({
    ...valid,
    card_message: "x".repeat(801),
  }), "too long");
});
