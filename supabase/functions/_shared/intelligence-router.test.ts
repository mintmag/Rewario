import { routeRewarioIntelligenceRequest } from "./intelligence-router.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function route(requestText: string, actorType: "customer" | "support_staff" | "merchant" | "supplier" | "admin" = "customer") {
  return routeRewarioIntelligenceRequest({
    requestText,
    actorType,
    authorizationVerified: true,
    scopeVerified: true,
  });
}

Deno.test("customer requests route to existing Digital Gifts and Surprises policies", () => {
  const gift = route("I need gift ideas for my sister's birthday", "customer");
  assert(gift.status === "routed" && gift.task.key === "gift_guidance", "Gift guidance should route to the registered gift task.");
  const surprise = route("Help me plan a Rewario Surprises physical gift", "customer");
  assert(surprise.status === "routed" && surprise.task.key === "surprise_guidance", "Physical Surprises must route separately.");
  const naturalGiftRequest = route("Help me choose a thoughtful birthday gift for my sister", "customer");
  assert(naturalGiftRequest.status === "routed" && naturalGiftRequest.task.key === "gift_guidance", "Natural-language gift requests must route to the Concierge.");
});

Deno.test("customer gift and value-service status requests require an existing record scope", () => {
  const gift = route("Please track my gift and tell me if it has been delivered", "customer");
  assert(gift.status === "routed" && gift.task.key === "gift_status_explanation", "Gift status must route to the read-only gift task.");
  assert(gift.status === "routed" && gift.requiredContext.includes("gift_reference_or_authenticated_gift_list"), "Gift status must declare its required record context.");
  const airtime = route("Check my airtime transaction status", "customer");
  assert(airtime.status === "routed" && airtime.task.key === "service_status_explanation", "Airtime status must route to the read-only service task.");
  assert(airtime.status === "routed" && airtime.requiredContext.length > 0, "Service status must declare required record context.");
});

Deno.test("creative requests route to the existing message and vector card studios", () => {
  const message = route("Please compose a heartfelt gift message for my mother", "customer");
  assert(message.status === "routed" && message.task.key === "message_draft", "Message composition should route to Message Studio.");
  const card = route("Design a birthday card with roses and gold details", "customer");
  assert(card.status === "routed" && card.task.key === "card_design_brief", "Card design should route to Card Studio.");
});

Deno.test("support, merchant and supplier tasks respect their actor allowlists", () => {
  const customerSupport = route("I need help with a failed gift", "customer");
  assert(customerSupport.status === "routed" && customerSupport.task.key === "support_case_guidance", "Customer support guidance should be available.");
  const staff = route("Summarise this support case", "support_staff");
  assert(staff.status === "routed" && staff.task.key === "support_case_summary", "Support staff can route assigned-case summary requests.");
  assert(staff.status === "routed" && staff.requiredContext.includes("assigned_case_reference"), "Support task must declare assigned case context.");
  const merchant = route("Explain my merchant onboarding verification documents", "merchant");
  assert(merchant.status === "routed" && merchant.task.key === "merchant_submission_guidance", "Merchant requests should route to merchant guidance.");
  const supplier = route("What is the status of my supplier procurement order?", "supplier");
  assert(supplier.status === "routed" && supplier.task.key === "supplier_procurement_status", "Supplier requests should route to supplier-owned procurement status.");
});

Deno.test("admin tasks route to scoped operational and security policies", () => {
  const ops = route("Give me the platform operations overview and metrics", "admin");
  assert(ops.status === "routed" && ops.task.key === "operations_summary", "Admin operations overview should route to aggregate reporting.");
  const security = route("Review suspicious security access events", "admin");
  assert(security.status === "routed" && security.task.key === "security_event_triage", "Security events should route to triage, not automatic closure.");
  const sla = route("Show the support SLA backlog", "admin");
  assert(sla.status === "routed" && sla.task.key === "support_sla_review", "SLA backlog should route to a recommendation task.");
});

Deno.test("ambiguous requests require clarification instead of selecting a guessed task", () => {
  const result = route("Help me with a gift card design and the gift delivery status", "customer");
  assert(result.status === "clarification_required", "Multiple matching domains must require clarification.");
  assert(result.candidateTaskKeys.length > 1, "The candidate task list should explain the ambiguity.");
});

Deno.test("high-risk financial, fulfilment and privilege requests never route to execution", () => {
  for (const text of [
    "Refund this gift",
    "Issue credit to this customer's balance",
    "Approve the merchant",
    "Release production",
    "Mark the delivery as delivered",
    "Change permissions and grant admin",
    "Close the security alert",
  ]) {
    const result = route(text, "admin");
    assert(result.status === "unsupported" && result.reason === "high_risk_action", "High-risk action must be blocked: " + text);
  }
});

Deno.test("unverified identity or scope is denied before any task routing", () => {
  const identity = routeRewarioIntelligenceRequest({
    requestText: "Show me the operations overview",
    actorType: "admin",
    authorizationVerified: false,
    scopeVerified: true,
  });
  assert(identity.status === "denied", "Unverified identity must be denied.");
  const scope = routeRewarioIntelligenceRequest({
    requestText: "Show me the operations overview",
    actorType: "admin",
    authorizationVerified: true,
    scopeVerified: false,
  });
  assert(scope.status === "denied", "Unverified scope must be denied.");
});

Deno.test("unknown requests and malformed or oversized input fail safely", () => {
  assert(route("Tell me a joke about penguins").status === "unsupported", "Unrelated requests must not be routed.");
  assert(routeRewarioIntelligenceRequest({
    requestText: "x".repeat(501),
    actorType: "customer",
    authorizationVerified: true,
    scopeVerified: true,
  }).status === "unsupported", "Oversized requests must be rejected.");
  assert(routeRewarioIntelligenceRequest({
    requestText: { intent: "gift_guidance" },
    actorType: "customer",
    authorizationVerified: true,
    scopeVerified: true,
  }).status === "unsupported", "Object-shaped or browser-supplied task claims must not be accepted.");
});
