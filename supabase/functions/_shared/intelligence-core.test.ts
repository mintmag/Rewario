import {
  authorizeIntelligenceTask,
  getIntelligenceTaskPolicy,
  IntelligencePolicyError,
  REWARIO_INTELLIGENCE_TASKS,
  isCustomerIntelligenceActor,
} from "./intelligence-core.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function assertThrows(operation: () => unknown, message: string): void {
  let thrown = false;
  try { operation(); } catch (error) {
    thrown = error instanceof IntelligencePolicyError;
  }
  assert(thrown, message);
}

Deno.test("customer Concierge actor resolution trusts only verified app metadata role", () => {
  assert(isCustomerIntelligenceActor({}), "An ordinary authenticated account defaults to customer.");
  assert(isCustomerIntelligenceActor({ role: "customer" }), "Explicit customer role is allowed.");
  assert(!isCustomerIntelligenceActor({ role: "admin" }), "Admin role must not enter customer Concierge.");
  assert(!isCustomerIntelligenceActor({ role: "support_staff" }), "Support staff role must not enter customer Concierge.");
  assert(!isCustomerIntelligenceActor({ role: 42 }), "Malformed explicit roles must fail closed.");
});

Deno.test("Rewario Intelligence routes customer tasks only after server verification", () => {
  const task = authorizeIntelligenceTask({
    taskKey: "gift_guidance",
    actorType: "customer",
    authorizationVerified: true,
    scopeVerified: true,
  });
  assert(task.domain === "gifting" && task.autonomy === "advisory",
    "Customer gift guidance must remain advisory.");
  const surpriseTask = authorizeIntelligenceTask({ taskKey: "surprise_guidance", actorType: "customer", authorizationVerified: true, scopeVerified: true });
  assert(surpriseTask.autonomy === "advisory" && surpriseTask.execution === "no_execution",
    "Physical Surprises guidance must remain separate and advisory.");
  assertThrows(() => authorizeIntelligenceTask({
    taskKey: "gift_guidance",
    actorType: "customer",
    authorizationVerified: false,
    scopeVerified: true,
  }), "Unverified identity must be rejected.");
  assertThrows(() => authorizeIntelligenceTask({
    taskKey: "gift_guidance",
    actorType: "customer",
    authorizationVerified: true,
    scopeVerified: false,
  }), "Unverified data scope must be rejected.");
});

Deno.test("customer, merchant, supplier and staff actors cannot invoke admin intelligence", () => {
  for (const actorType of ["customer", "merchant", "supplier", "support_staff"] as const) {
    assertThrows(() => authorizeIntelligenceTask({
      taskKey: "operations_summary",
      actorType,
      authorizationVerified: true,
      scopeVerified: true,
    }), actorType + " must not access admin operational summaries.");
  }
  const adminTask = authorizeIntelligenceTask({
    taskKey: "operations_summary",
    actorType: "admin",
    authorizationVerified: true,
    scopeVerified: true,
  });
  assert(adminTask.dataAccess === "permission_scoped_aggregate",
    "Admin summaries must remain scoped to permitted aggregate data.");
});

Deno.test("support reply assistance drafts but never sends a customer reply", () => {
  const task = authorizeIntelligenceTask({
    taskKey: "support_reply_draft",
    actorType: "support_staff",
    authorizationVerified: true,
    scopeVerified: true,
  });
  assert(task.autonomy === "draft_only", "Support replies must require staff review.");
  assert(task.execution === "no_execution", "The Intelligence Core must not send replies.");
});

Deno.test("workflow recommendations cannot bypass existing authorised APIs", () => {
  const task = authorizeIntelligenceTask({
    taskKey: "workflow_recommendation",
    actorType: "admin",
    authorizationVerified: true,
    scopeVerified: true,
  });
  assert(task.autonomy === "approval_required", "Administrative workflow changes require approval.");
  assert(task.execution === "existing_authorized_api_only",
    "Any eventual write must use the existing permission-checked API.");
});

Deno.test("unknown tasks and cross-domain actor requests fail closed", () => {
  assert(getIntelligenceTaskPolicy("refund_customer") === null,
    "Financial execution must not exist in the assistant task registry.");
  assertThrows(() => authorizeIntelligenceTask({
    taskKey: "supplier_procurement_status",
    actorType: "merchant",
    authorizationVerified: true,
    scopeVerified: true,
  }), "Merchants must not inspect supplier-only procurement status.");
  assertThrows(() => authorizeIntelligenceTask({
    taskKey: "made_up_admin_task",
    actorType: "admin",
    authorizationVerified: true,
    scopeVerified: true,
  }), "Unknown tasks must be rejected.");
});

Deno.test("all registered tasks declare a bounded autonomy and execution boundary", () => {
  assert(REWARIO_INTELLIGENCE_TASKS.length >= 15, "Expected coverage across Rewario's main operating domains.");
  for (const task of REWARIO_INTELLIGENCE_TASKS) {
    assert(task.key.length > 0 && task.description.length > 0, "Every task needs a stable key and description.");
    assert(["read_only", "advisory", "draft_only", "recommendation_only", "approval_required"].includes(task.autonomy),
      "Unknown autonomy mode for " + task.key);
    assert(["no_execution", "existing_authorized_api_only"].includes(task.execution),
      "Unbounded execution mode for " + task.key);
  }
});
