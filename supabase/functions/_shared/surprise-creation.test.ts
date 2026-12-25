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
  card_design_id: "123e4567-e89b-42d3-a456-426614174000",
  print_option_id: "123e4567-e89b-42d3-a456-426614174001",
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

Deno.test("rejects product orders until procurement and pricing are activated", () => {
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, order_type: "product_plus_card" }), "supported Rewario Surprises order type");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, product_id: "untrusted" }), "unsupported properties");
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
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, preferred_delivery_date: "19/12/2026" }), "date");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, preferred_delivery_date: "2026-12-18" }, Date.parse("2026-12-19T10:00:00Z")), "today or a future");
});

Deno.test("does not accept a client-selected order status, price or sender identity", () => {
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, order_status: "paid" }), "unsupported properties");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, total_amount_minor: 1 }), "unsupported properties");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, sender_user_id: "attacker" }), "unsupported properties");
});

Deno.test("requires a valid card design and print specification for every order", () => {
  const result = parseSurpriseCardOrderInput(valid);
  assert(result.cardDesignId === valid.card_design_id, "Card design ID should be retained.");
  assert(result.printOptionId === valid.print_option_id, "Print option ID should be retained.");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, card_design_id: undefined }), "Invalid identifier");
  assertThrows(() => parseSurpriseCardOrderInput({ ...valid, print_option_id: "not-a-uuid" }), "Invalid identifier");
});
