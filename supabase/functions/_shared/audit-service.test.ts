import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createAuditService } from "./audit-service.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const databaseId = "3b241101-e2bb-4255-8caf-4136c566a962";

function eventInput() {
  return {
    category: "gift" as const,
    action: "created" as const,
    outcome: "success" as const,
    actor: {
      type: "customer" as const,
      id: "4b241101-e2bb-4255-8caf-4136c566a963",
    },
    description: "A digital gift was created.",
    metadata: { channel: "web" },
  };
}

Deno.test("audit service validates, persists and returns the database event ID", async () => {
  let rpcCalls = 0;
  let rpcName = "";
  const client = {
    rpc: async (name: string) => {
      rpcCalls += 1;
      rpcName = name;
      return { data: databaseId, error: null };
    },
  } as unknown as SupabaseClient;

  const result = await createAuditService(client).record(eventInput());

  assert(rpcCalls === 1, "Expected exactly one persistence call.");
  assert(rpcName === "append_audit_log", "Expected audit append RPC.");
  assert(result.eventId === databaseId, "Expected canonical database event ID.");
  assert(
    typeof result.correlationEventId === "string" &&
      result.correlationEventId.length > 0,
    "Expected local correlation event ID.",
  );
  assert(
    result.correlationEventId !== result.eventId,
    "Local and database event IDs must remain distinguishable.",
  );
});

Deno.test("audit service rejects invalid events before database access", async () => {
  let rpcCalls = 0;
  const client = {
    rpc: async () => {
      rpcCalls += 1;
      return { data: databaseId, error: null };
    },
  } as unknown as SupabaseClient;

  let thrown: unknown;
  try {
    await createAuditService(client).record({
      ...eventInput(),
      category: "not-a-category" as never,
    });
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Invalid event must reject.");
  assert(rpcCalls === 0, "Invalid event must not reach database.");
});

Deno.test("audit service propagates persistence failure", async () => {
  const client = {
    rpc: async () => ({
      data: null,
      error: { message: "database unavailable" },
    }),
  } as unknown as SupabaseClient;

  let thrown: unknown;
  try {
    await createAuditService(client).record(eventInput());
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Persistence failure must reject.");
  assert(
    thrown.message === "Persistent audit append failed.",
    "Persistence failure must remain sanitized.",
  );
});

Deno.test("audit service forwards configured validation limits", async () => {
  let rpcCalls = 0;
  const client = {
    rpc: async () => {
      rpcCalls += 1;
      return { data: databaseId, error: null };
    },
  } as unknown as SupabaseClient;

  let thrown: unknown;
  try {
    await createAuditService(client).record(
      {
        ...eventInput(),
        description: "x".repeat(101),
      },
      { maxDescriptionLength: 100 },
    );
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Configured validation limit must apply.");
  assert(rpcCalls === 0, "Invalid event must not reach database.");
});
