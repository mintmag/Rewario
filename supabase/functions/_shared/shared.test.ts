import {
  normalizeError,
} from "./errors.ts";
import {
  IdempotencyError,
} from "./idempotency.ts";
import {
  OrderLifecycleError,
} from "./order-lifecycle.ts";
import {
  PartnerError,
} from "./partners.ts";
import {
  GiftLifecycleError,
  validateGiftRedemption,
} from "./gift-lifecycle.ts";
import {
  moneyFromMinorUnits,
} from "./money.ts";
import {
  handleApiError,
} from "./response.ts";
import {
  isHighRiskAuditEvent,
  sanitizeAuditMetadata,
} from "./audit.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

Deno.test("unknown errors never expose their internal message", () => {
  const result = normalizeError(
    new Error("database password leaked"),
  );

  assert(result.status === 500, "Unknown errors must use HTTP 500.");
  assert(
    !result.message.includes("database password"),
    "Internal error text must not be exposed.",
  );
});

Deno.test("idempotency key conflicts retain their stable error code", () => {
  const result = normalizeError(
    new IdempotencyError(
      "The same key was used with different data.",
      "IDEMPOTENCY_KEY_CONFLICT",
      409,
    ),
  );

  assert(
    result.code === "IDEMPOTENCY_CONFLICT",
    "Expected the stable idempotency conflict code.",
  );
  assert(result.status === 409, "Expected HTTP 409.");
});

Deno.test("missing order and partner resources normalize as not found", () => {
  const order = normalizeError(
    new OrderLifecycleError("ORDER_NOT_FOUND", "Order does not exist."),
  );
  const partner = normalizeError(
    new PartnerError("PARTNER_NOT_FOUND", "Partner does not exist."),
  );

  assert(order.code === "RESOURCE_NOT_FOUND", "Order should normalize as not found.");
  assert(partner.code === "RESOURCE_NOT_FOUND", "Partner should normalize as not found.");
});

Deno.test("API error responses do not expose unknown exception messages", async () => {
  const response = handleApiError(
    new Error("private database connection string"),
  );
  const body = await response.json();

  assert(response.status === 500, "Expected HTTP 500.");
  assert(
    !JSON.stringify(body).includes("private database connection string"),
    "Response must not expose internal exception text.",
  );
});

Deno.test("gift redemption rejects currency mismatches before comparing values", () => {
  let thrown: unknown;

  try {
    validateGiftRedemption({
      originalValue: moneyFromMinorUnits(10000n, "NGN"),
      previouslyRedeemed: moneyFromMinorUnits(0n, "USD"),
      requestedRedemption: moneyFromMinorUnits(1000n, "NGN"),
    });
  } catch (error) {
    thrown = error;
  }

  assert(
    thrown instanceof GiftLifecycleError,
    "Expected a GiftLifecycleError for mismatched currencies.",
  );
  assert(
    thrown.code === "GIFT_CURRENCY_MISMATCH",
    "Expected the currency mismatch error code.",
  );
});

Deno.test("role and permission resources are classified as high risk", () => {
  const roleEvent = {
    category: "administration",
    severity: "info",
    action: "updated",
    resource: { type: "role", id: "role-1" },
  } as Parameters<typeof isHighRiskAuditEvent>[0];

  const permissionEvent = {
    category: "authorization",
    severity: "info",
    action: "assigned",
    resource: { type: "permission", id: "permission-1" },
  } as Parameters<typeof isHighRiskAuditEvent>[0];

  assert(isHighRiskAuditEvent(roleEvent), "Role resource events must be high risk.");
  assert(
    isHighRiskAuditEvent(permissionEvent),
    "Permission resource events must be high risk.",
  );
});

Deno.test("audit metadata rejects non-plain objects", () => {
  let thrown: unknown;

  try {
    sanitizeAuditMetadata(new Date());
  } catch (error) {
    thrown = error;
  }

  assert(
    thrown instanceof Error && thrown.name === "AuditError",
    "Expected AuditError for Date metadata.",
  );
});
