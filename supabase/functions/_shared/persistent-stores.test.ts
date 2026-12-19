import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  createSupabaseIdempotencyStore,
  createSupabaseRateLimitStore,
} from "./persistent-stores.ts";
import type { IdempotencyRecord } from "./idempotency.ts";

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

Deno.test("persistent rate-limit adapter maps atomic database results", async () => {
  const client = mockClient((name, args) => {
    assert(name === "rewario_consume_rate_limit", "Unexpected RPC name.");
    assert(args.p_limit === 8, "Expected configured limit.");
    return [{
      allowed: true,
      limit_value: 8,
      remaining: 7,
      reset_at_ms: 1900000000000,
      retry_after_seconds: 0,
    }];
  });

  const store = createSupabaseRateLimitStore(client);
  const result = await store.consume("gift-reveal:" + "a".repeat(64), 8, 60, 1);

  assert(result.allowed, "First request should be allowed.");
  assert(result.remaining === 7, "Expected one consumed request.");
});

Deno.test("persistent rate-limit adapter fails closed on database errors", async () => {
  const client = {
    rpc: async () => ({
      data: null,
      error: { message: "internal database detail" },
    }),
  } as unknown as SupabaseClient;

  const store = createSupabaseRateLimitStore(client);
  let thrown: unknown;

  try {
    await store.consume("gift-reveal:" + "a".repeat(64), 5, 60, 1);
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Storage error must reject.");
  assert(
    !thrown.message.includes("internal database detail"),
    "Database details must not be exposed.",
  );
});

Deno.test("persistent idempotency adapter maps claim ownership and lease", async () => {
  const claimToken = "3b241101-e2bb-4255-8caf-4136c566a962";
  const client = mockClient((name, args) => {
    assert(name === "rewario_claim_idempotency", "Unexpected claim RPC.");
    assert(args.p_claim_token === claimToken, "Claim token must be passed.");
    return [{
      acquired: true,
      record: {
        keyHash: "a".repeat(64),
        operation: "gift-create",
        userId: "user-1",
        requestHash: "b".repeat(64),
        status: "processing",
        responseStatus: null,
        responseBody: null,
        claimToken,
        leaseExpiresAt: 1900000300000,
        createdAt: 1900000000000,
        updatedAt: 1900000000000,
        expiresAt: 1900086400000,
      },
    }];
  });

  const record: IdempotencyRecord = {
    keyHash: "a".repeat(64),
    operation: "gift-create",
    userId: "user-1",
    requestHash: "b".repeat(64),
    status: "processing",
    responseStatus: null,
    responseBody: null,
    claimToken,
    leaseExpiresAt: 1900000300000,
    createdAt: 1900000000000,
    updatedAt: 1900000000000,
    expiresAt: 1900086400000,
  };

  const store = createSupabaseIdempotencyStore(client);
  const result = await store.claim(record);

  assert(result.acquired, "Expected to acquire the claim.");
  assert(result.record.claimToken === claimToken, "Expected claim token round-trip.");
  assert(result.record.leaseExpiresAt > result.record.createdAt, "Expected a lease.");
});

Deno.test("idempotency completion uses the exact claim token", async () => {
  const claimToken = "3b241101-e2bb-4255-8caf-4136c566a962";
  let observedToken = "";
  const client = mockClient((name, args) => {
    assert(name === "rewario_complete_idempotency", "Unexpected completion RPC.");
    observedToken = String(args.p_claim_token);
    return true;
  });

  const store = createSupabaseIdempotencyStore(client);
  await store.complete("a".repeat(64), "b".repeat(64), 200, { giftId: "gift-1" }, claimToken);

  assert(observedToken === claimToken, "Completion must prove claim ownership.");
});

Deno.test("idempotency completion rejects oversized replay responses", async () => {
  let rpcCalled = false;
  const client = mockClient(() => {
    rpcCalled = true;
    return true;
  });

  const store = createSupabaseIdempotencyStore(client);
  let thrown: unknown;

  try {
    await store.complete(
      "a".repeat(64),
      "b".repeat(64),
      200,
      { payload: "x".repeat(70000) },
      "3b241101-e2bb-4255-8caf-4136c566a962",
    );
  } catch (error) {
    thrown = error;
  }

  assert(thrown instanceof Error, "Oversized response must be rejected.");
  assert(!rpcCalled, "Oversized response must not reach the database.");
});
