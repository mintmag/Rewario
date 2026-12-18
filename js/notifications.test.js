import { assertEquals } from "jsr:@std/assert@1";
import { formatNotificationDate, safeNotificationActionUrl } from "./notifications.js";

function assertEquals(actual, expected) { if (actual !== expected) throw new Error(`Expected ${String(expected)}, received ${String(actual)}`); }\n\nDeno.test("notification action URLs allow same-origin relative links", () => {
  assertEquals(safeNotificationActionUrl("/account/gifts", "https://rewario.example"), "https://rewario.example/account/gifts");
});
Deno.test("notification action URLs allow HTTPS destinations", () => {
  assertEquals(safeNotificationActionUrl("https://partner.example/redeem", "https://rewario.example"), "https://partner.example/redeem");
});
Deno.test("notification action URLs reject unsafe destinations", () => {
  assertEquals(safeNotificationActionUrl("//attacker.example/path", "https://rewario.example"), null);
  assertEquals(safeNotificationActionUrl("javascript:alert(1)", "https://rewario.example"), null);
  assertEquals(safeNotificationActionUrl("http://attacker.example/path", "https://rewario.example"), null);
  assertEquals(safeNotificationActionUrl("https://user:pass@partner.example/path", "https://rewario.example"), null);
});
Deno.test("invalid notification timestamps have a safe fallback", () => {
  assertEquals(formatNotificationDate("not-a-date"), "Recently");
});
