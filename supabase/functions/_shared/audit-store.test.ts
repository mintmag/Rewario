import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createAuditRecord } from "./audit.ts";
import { createSupabaseAuditStore } from "./audit-store.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function mockClient(
  handler: (name: string, args: Record<string, unknown>) => unknown,
): SupabaseClient {
  return {
    rpc: async (name: string, args: Record<string, unknown>) => ({
      data: handler(name, args),
      error: null,
    }),
  } as unknown as SupabaseClient;
}

const persistedId = "3b241101-e2bb-4255-8caf-4136c566a962";
const userId = "4b241101-e2bb-4255-8caf-4136c566a963";

function sampleRecord() {
  return createAuditRecord({
    category: "gift",
    action: "created",
    outcome: "success",
    actor: {
      type: "customer",
      id: userId,
      role: "customer",
      countryCode: "NG",
      stateId: "FCT",
      cityId: "Abuja",
      email: "not-persisted@example.test",
    },
    resource: { type: "gift", id: "gift-123", name: "Birthday gift" },
    description: "Customer created a digital gift.",
    request: {
      requestId: "req-123",
      correlationId: "corr-456",
      ipAddress: "203.0.113.10",
      userAgent: "test-agent",
      method: "POST",
      path: "/functions/v1/create-gift?token=do-not-store",
    },
    changes: [
      { field: "display_name", previousValue: "Old", newValue: "New" },
    ],
    metadata: {
      channel: "web",
      nested: {
        access_token: "must-not-persist",
        safeFlag: true,
      },
    },
    occurredAt: "2026-12-18T12:00:00.000Z",
  });
}

Deno.test("audit adapter maps validated application events to append_audit_log", async () => {
  let capturedName = "";
  let captured: Record<string, unknown> = {};
  const client = mockClient((name, args) => {
    capturedName = name;
    captured = args;
    return persistedId;
  });

  const store = createSupabaseAuditStore(client);
  const id = await store.append(sampleRecord());

  assert(id === persistedId, "Expected database-generated event ID.");
  assert(capturedName === "append_audit_log", "Expected append RPC.");
  assert(captured.p_event_category === "gift", "Category mapping failed.");
  assert(captured.p_action === "created", "Action mapping failed.");
  assert(captured.p_actor_type === "customer", "Actor type mapping failed.");
  assert(captured.p_actor_user_id === userId, "Verified user UUID mapping failed.");
  assert(captured.p_actor_reference === null, "User actor should not use reference column.");
  assert(captured.p_target_type === "gift", "Resource type mapping failed.");
  assert(captured.p_target_id === "gift-123", "Resource ID mapping failed.");
  assert(captured.p_result === "success", "Outcome mapping failed.");
  assert(captured.p_request_id === "req-123", "Request ID mapping failed.");
  assert(captured.p_correlation_id === "corr-456", "Correlation ID mapping failed.");
  assert(captured.p_occurred_at === "2026-12-18T12:00:00.000Z", "Timestamp mapping failed.");
  assert(!("p_actor_email" in captured), "Actor email must not be persisted.");
});

Deno.test("audit adapter removes prohibited metadata keys and omits untrusted request details", async () => {
  let captured: Record<string, unknown> = {};
  const client = mockClient((_name, args) => {
    captured = args;
    return persistedId;
  });

  await createSupabaseAuditStore(client).append(sampleRecord());
  const metadata = captured.p_metadata as Record<string, unknown>;
  const application = metadata.application as Record<string, unknown>;
  const nested = application.nested as Record<string, unknown>;
  const request = metadata.request as Record<string, unknown>;

  assert(application.channel === "web", "Safe application metadata should be retained.");
  assert(!("access_token" in nested), "Sensitive nested key must be removed.");
  assert(request.method === "POST", "Safe request method should be retained.");
  assert(request.path === "/functions/v1/create-gift", "Query string must be removed.");
  assert(!("ipAddress" in request), "IP address must be omitted.");
  assert(!("userAgent" in request), "User-agent must be omitted.");
  assert(!("email" in captured), "Actor email must not be persisted.");
});

Deno.test("non-user actors are stored as actor references, not auth user UUIDs", async () => {
  let captured: Record<string, unknown> = {};
  const client = mockClient((_name, args) => {
    captured = args;
    return persistedId;
  });

  const record = createAuditRecord({
    category: "merchant",
    action: "updated",
    outcome: "success",
    actor: { type: "merchant", id: "merchant-42", role: "owner" },
    description: "Merchant profile updated.",
  });

  await createSupabaseAuditStore(client).append(record);
  assert(captured.p_actor_user_id === null, "Merchant ID must not be treated as auth user UUID.");
  assert(captured.p_actor_reference === "merchant-42", "Merchant reference must be retained.");
});

Deno.test("audit adapter fails generically when the database RPC fails", async () => {
  const client = {
    rpc: async () => ({
      data: null,
      error: { message: "private SQL and table details" },
    }),
  } as unknown as SupabaseClient;

  let thrown: unknown;
  try {
    await createSupabaseAuditStore(client).append(sampleRecord());
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Database error must reject.");
  assert(!thrown.message.includes("private SQL"), "SQL details must not leak.");
});

Deno.test("audit adapter rejects malformed database event IDs", async () => {
  const client = mockClient(() => "not-a-uuid");
  let thrown: unknown;
  try {
    await createSupabaseAuditStore(client).append(sampleRecord());
  } catch (error) {
    thrown = error;
  }
  assert(thrown instanceof Error, "Malformed database ID must reject.");
});
