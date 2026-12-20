import { parseAdminGiftRedemptionAction } from "./admin-gift-redemption.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(fn: () => unknown) {
  let thrown = false;
  try { fn(); } catch { thrown = true; }
  if (!thrown) throw new Error("Expected invalid administrative input to be rejected.");
}
const orderId = "50000000-0000-4000-8000-000000000001";
Deno.test("admin redemption list parser applies bounded defaults", () => {
  const result = parseAdminGiftRedemptionAction({ action: "list" });
  assertEquals(result.action, "list");
  if (result.action === "list") {
    assertEquals(result.status, "pending");
    assertEquals(result.limit, 30);
    assertEquals(result.offset, 0);
  }
});
Deno.test("admin redemption parser accepts fulfill and release actions", () => {
  const fulfilled = parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: orderId, provider_reference: "PROVIDER-REF-001",
  });
  assertEquals(fulfilled.action, "fulfill");
  const failed = parseAdminGiftRedemptionAction({
    action: "fail", order_id: orderId, reason: "Provider reported unsuccessful delivery.",
  });
  assertEquals(failed.action, "fail");
});
Deno.test("admin redemption parser rejects client-supplied actor IDs and unsafe actions", () => {
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: orderId, provider_reference: "REF-001", actor_user_id: orderId,
  }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "promote", user_id: orderId }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: "not-a-uuid", provider_reference: "REF-001",
  }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "list", status: "unknown", limit: 1000,
  }));
});

Deno.test("admin redemption list parser enforces inclusive bounds and accepts numeric strings", () => {
  const result = parseAdminGiftRedemptionAction({
    action: "list", status: "processing", limit: "100", offset: "10000",
  });
  if (result.action !== "list") throw new Error("Expected list action.");
  assertEquals(result.status, "processing");
  assertEquals(result.limit, 100);
  assertEquals(result.offset, 10000);

  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", limit: 0 }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", limit: 101 }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", offset: -1 }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", offset: 10001 }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", limit: 1.5 }));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", offset: "not-a-number" }));
});

Deno.test("admin redemption parser trims references and enforces reference and reason limits", () => {
  const result = parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: orderId, provider_reference: "  REF-001  ",
  });
  if (result.action !== "fulfill") throw new Error("Expected fulfill action.");
  assertEquals(result.providerReference, "REF-001");

  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: orderId, provider_reference: "x".repeat(201),
  }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fulfill", order_id: orderId, provider_reference: "ab",
  }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fail", order_id: orderId, reason: "  ",
  }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "cancel", order_id: orderId, reason: "x".repeat(501),
  }));
});

Deno.test("admin redemption parser rejects non-object bodies and unexpected fields per action", () => {
  assertThrows(() => parseAdminGiftRedemptionAction(null));
  assertThrows(() => parseAdminGiftRedemptionAction([]));
  assertThrows(() => parseAdminGiftRedemptionAction("list"));
  assertThrows(() => parseAdminGiftRedemptionAction({ action: "list", country_code: "NG" }));
  assertThrows(() => parseAdminGiftRedemptionAction({
    action: "fail", order_id: orderId, reason: "Provider failure.", country_code: "NG",
  }));
});
