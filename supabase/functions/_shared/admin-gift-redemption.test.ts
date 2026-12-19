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
