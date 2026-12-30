import {
  extractConciergeAdvice,
  shapeSentGiftHistory,
  shapeValueServiceHistory,
} from "./intelligence-customer.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("gift history shaping exposes only a bounded customer-safe status projection", () => {
  const result = shapeSentGiftHistory({
    success: true,
    data: {
      gifts: [{
        id: "internal-id",
        gift_reference: "RW-12345",
        status: "opened",
        created_at: "2026-12-29T10:00:00Z",
        currency_code: "NGN",
        original_value_minor: "500000",
        remaining_value_minor: "250000",
        currency_exponent: 2,
        recipient_name: "Private Recipient",
        private_pin_hash: "must-not-leak",
      }],
      pagination: { has_more: true },
    },
  });
  assert(result.records.length === 1, "Expected one gift record.");
  assert(result.records[0].reference === "RW-12345", "Expected the public gift reference.");
  assert(result.records[0].status_explanation.includes("opened"), "Expected a status explanation.");
  assert(!("private_pin_hash" in result.records[0]), "Private gift secrets must not be projected.");
  assert(!("recipient_name" in result.records[0]), "Recipient personal details must not be projected.");
  assert(result.hasMore, "Pagination state should be preserved.");
});

Deno.test("gift history shaping handles empty history without claiming no older gifts exist", () => {
  const result = shapeSentGiftHistory({ success: true, data: { gifts: [], pagination: { has_more: false } } });
  assert(result.records.length === 0, "Expected an empty result.");
  assert(result.summary.includes("does not establish"), "The summary must not overstate absence.");
});

Deno.test("value-service shaping preserves masked recipients and provider status only", () => {
  const result = shapeValueServiceHistory({
    success: true,
    data: {
      purchases: [{
        id: "transaction-1",
        service: "airtime",
        network: "MTN",
        recipient: "80••••1234",
        amount_minor: "100000",
        currency: "NGN",
        status: "successful",
        created_at: "2026-12-29T10:00:00Z",
        completed_at: "2026-12-29T10:00:02Z",
        raw_provider_payload: { token: "secret" },
      }],
      total: 1,
      has_more: false,
    },
  });
  assert(result.records.length === 1, "Expected one transaction.");
  assert(result.records[0].recipient === "80••••1234", "The already-masked recipient should be preserved.");
  assert(result.records[0].status === "successful", "Provider status should be preserved.");
  assert(!("raw_provider_payload" in result.records[0]), "Raw provider payload must not leak.");
});

Deno.test("result shapers reject malformed or unsuccessful upstream responses", () => {
  let giftRejected = false;
  try { shapeSentGiftHistory({ success: false, data: { gifts: [] } }); } catch { giftRejected = true; }
  assert(giftRejected, "Unsuccessful gift responses must be rejected.");
  let vtuRejected = false;
  try { shapeValueServiceHistory({ success: true, data: { purchases: "invalid" } }); } catch { vtuRejected = true; }
  assert(vtuRejected, "Malformed VTU responses must be rejected.");
  let conciergeRejected = false;
  try { extractConciergeAdvice({ success: true, data: { advisoryOnly: false } }); } catch { conciergeRejected = true; }
  assert(conciergeRejected, "Unexpected Concierge responses must be rejected.");
});
