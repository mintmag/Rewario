import { parseSurpriseProductOrderInput } from "./surprise-product-order.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
function assertThrows(fn: () => unknown, fragment: string): void {
  try {
    fn();
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes(fragment.toLowerCase())) return;
    throw error;
  }
  throw new Error("Expected validation error: " + fragment);
}

const productId = "123e4567-e89b-42d3-a456-426614174000";
const valid = {
  order_type: "product_plus_card",
  product_lines: [{ product_id: productId, quantity: 2 }],
  recipient_name: "Ada",
  recipient_phone: "+2348012345678",
  delivery_state: "Kano",
  delivery_city: "Kano",
  delivery_address: "12 Example Street",
  card_message: "A thoughtful note.",
  card_design_id: "123e4567-e89b-42d3-a456-426614174001",
  print_option_id: "123e4567-e89b-42d3-a456-426614174002",
};

Deno.test("accepts physical products only when the mandatory printed card is included", () => {
  const parsed = parseSurpriseProductOrderInput(valid, Date.parse("2026-12-25T10:00:00Z"));
  assert(parsed.orderType === "product_plus_card", "Expected product-plus-card order.");
  assert(parsed.productLines.length === 1 && parsed.productLines[0].productId === productId, "Product ID should be retained.");
  assert(parsed.productLines[0].quantity === 2, "Quantity should be retained.");
  assert(parsed.preserveSurprise, "Surprise preservation should default to true.");
});

Deno.test("preserves the mandatory card design, print specification and message", () => {
  const parsed = parseSurpriseProductOrderInput({
    ...valid,
    order_type: "product_plus_card",
    card_message: "Thinking of you.",
    card_design_id: "123e4567-e89b-42d3-a456-426614174001",
    print_option_id: "123e4567-e89b-42d3-a456-426614174002",
  });
  assert(parsed.orderType === "product_plus_card", "Expected product-plus-card order.");
  assert(parsed.cardMessage === "Thinking of you.", "Card message should be retained.");
  assert(parsed.cardDesignId === "123e4567-e89b-42d3-a456-426614174001", "Card design is mandatory.");
  assert(parsed.printOptionId === "123e4567-e89b-42d3-a456-426614174002", "Card print specification is mandatory.");
});

Deno.test("rejects client prices, supplier identifiers and order-state fields", () => {
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, total_amount_minor: 1 }), "unsupported properties");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, supplier_id: productId }), "unsupported properties");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, supplier_offer_id: productId }), "unsupported properties");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, order_status: "paid" }), "unsupported properties");
});

Deno.test("rejects duplicate product lines, malformed IDs and unsafe quantities", () => {
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, product_lines: [
    { product_id: productId, quantity: 1 }, { product_id: productId, quantity: 2 },
  ] }), "only once");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, product_lines: [{ product_id: "bad", quantity: 1 }] }), "product ID is invalid");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, product_lines: [{ product_id: productId, quantity: 0 }] }), "quantity is invalid");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, product_lines: [{ product_id: productId, quantity: 1.5 }] }), "quantity is invalid");
});

Deno.test("rejects a product-only order because every physical surprise must include a card", () => {
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, order_type: "product_only" }), "supported Rewario Surprises order type");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, card_design_id: undefined }), "designed, printed and personalised Rewario card");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, print_option_id: undefined }), "designed, printed and personalised Rewario card");
  assertThrows(() => parseSurpriseProductOrderInput({ ...valid, card_message: undefined }), "designed, printed and personalised Rewario card");
});

Deno.test("recipient calls require explicit authorisation and sender-selected delivery dates are rejected", () => {
  assertThrows(() => parseSurpriseProductOrderInput({
    ...valid,
    recipient_contact_preference: "delivery_coordination_call",
  }), "explicit authorisation");
  assertThrows(() => parseSurpriseProductOrderInput({
    ...valid,
    preferred_delivery_date: "25/12/2026",
  }), "unsupported properties");
});
