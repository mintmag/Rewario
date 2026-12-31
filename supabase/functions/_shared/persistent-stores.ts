/**
 * Rewario — Persistent Supabase storage adapters.
 *
 * These adapters call narrowly scoped PostgreSQL RPC functions.
 * They must be constructed with a server-side service-role client
 * inside an Edge Function only. Never import them into browser code.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type {
  IdempotencyClaim,
  IdempotencyRecord,
  IdempotencyStore,
} from "./idempotency.ts";
import type {
  RateLimitResult,
  RateLimitStore,
} from "./rate-limit.ts";

type RpcResult = {
  data: unknown;
  error: { message?: string } | null;
};

async function callRpc(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await client.rpc(functionName, args as never) as unknown as RpcResult;

  if (result.error) {
    // Do not expose database details to callers or logs.
    throw new Error(`Persistent storage operation failed: ${functionName}`);
  }

  return result.data;
}

function firstRow(value: unknown): Record<string, unknown> {
  const row = Array.isArray(value) ? value[0] : value;

  if (
    !row ||
    typeof row !== "object" ||
    Array.isArray(row)
  ) {
    throw new Error("Persistent storage returned an invalid row.");
  }

  return row as Record<string, unknown>;
}

function requiredString(
  value: unknown,
  field: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Persistent storage returned invalid ${field}.`);
  }
  return value;
}

function requiredNumber(
  value: unknown,
  field: string,
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Persistent storage returned invalid ${field}.`);
  }
  return parsed;
}

function mapIdempotencyRecord(value: unknown): IdempotencyRecord {
  const row = typeof value === "string"
    ? JSON.parse(value) as Record<string, unknown>
    : value;

  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new Error("Persistent storage returned an invalid idempotency record.");
  }

  const record = row as Record<string, unknown>;
  const status = requiredString(record.status, "idempotency status");

  if (
    status !== "processing" &&
    status !== "completed" &&
    status !== "failed"
  ) {
    throw new Error("Persistent storage returned an unknown idempotency status.");
  }

  return {
    keyHash: requiredString(record.keyHash, "idempotency key hash"),
    operation: requiredString(record.operation, "idempotency operation"),
    userId: requiredString(record.userId, "idempotency user ID"),
    requestHash: requiredString(record.requestHash, "idempotency request hash"),
    status,
    responseStatus: record.responseStatus === null
      ? null
      : requiredNumber(record.responseStatus, "response status"),
    responseBody: record.responseBody ?? null,
    claimToken: requiredString(record.claimToken, "idempotency claim token"),
    leaseExpiresAt: requiredNumber(record.leaseExpiresAt, "claim lease expiry"),
    createdAt: requiredNumber(record.createdAt, "creation time"),
    updatedAt: requiredNumber(record.updatedAt, "update time"),
    expiresAt: requiredNumber(record.expiresAt, "record expiry"),
  };
}

/**
 * Shared persistent fixed-window rate limiter.
 * PostgreSQL clock and atomic UPSERT determine bucket state.
 */
export function createSupabaseRateLimitStore(
  client: SupabaseClient,
): RateLimitStore {
  return {
    async consume(
      key: string,
      limit: number,
      windowSeconds: number,
      _nowMs: number,
    ): Promise<RateLimitResult> {
      const data = await callRpc(
        client,
        "rewario_consume_rate_limit",
        {
          p_bucket_key: key,
          p_limit: limit,
          p_window_seconds: windowSeconds,
        },
      );

      const row = firstRow(data);
      const allowed = row.allowed;

      if (typeof allowed !== "boolean") {
        throw new Error("Persistent rate-limit store returned invalid allowed state.");
      }

      return {
        allowed,
        limit: requiredNumber(row.limit_value, "rate-limit maximum"),
        remaining: requiredNumber(row.remaining, "rate-limit remaining count"),
        resetAt: requiredNumber(row.reset_at_ms, "rate-limit reset time"),
        retryAfterSeconds: requiredNumber(
          row.retry_after_seconds,
          "rate-limit retry delay",
        ),
      };
    },
  };
}

/**
 * Persistent idempotency store with database-enforced atomic claims.
 * Each claim receives a random ownership token and a five-minute lease.
 */
export function createSupabaseIdempotencyStore(
  client: SupabaseClient,
): IdempotencyStore {
  return {
    async claim(record: IdempotencyRecord): Promise<IdempotencyClaim> {
      const data = await callRpc(
        client,
        "rewario_claim_idempotency",
        {
          p_key_hash: record.keyHash,
          p_operation: record.operation,
          p_user_id: record.userId,
          p_request_hash: record.requestHash,
          p_claim_token: record.claimToken,
          p_expires_at_ms: record.expiresAt,
          p_lease_seconds: 300,
        },
      );

      const row = firstRow(data);
      if (typeof row.acquired !== "boolean") {
        throw new Error("Persistent idempotency store returned invalid claim state.");
      }

      return {
        acquired: row.acquired,
        record: mapIdempotencyRecord(row.record),
      };
    },

    async complete(
      keyHash: string,
      requestHash: string,
      responseStatus: number,
      responseBody: unknown,
      claimToken: string,
    ): Promise<void> {
      let serialized: string | undefined;

      try {
        serialized = JSON.stringify(responseBody);
      } catch {
        throw new Error("Idempotency response is not JSON serializable.");
      }

      if (
        serialized === undefined ||
        new TextEncoder().encode(serialized).byteLength > 65536
      ) {
        throw new Error("Idempotency response exceeds the safe storage limit.");
      }

      const safeBody = JSON.parse(serialized) as unknown;

      await callRpc(
        client,
        "rewario_complete_idempotency",
        {
          p_key_hash: keyHash,
          p_request_hash: requestHash,
          p_claim_token: claimToken,
          p_response_status: responseStatus,
          p_response_body: safeBody,
        },
      );
    },

    async fail(
      keyHash: string,
      requestHash: string,
      claimToken: string,
    ): Promise<void> {
      await callRpc(
        client,
        "rewario_fail_idempotency",
        {
          p_key_hash: keyHash,
          p_request_hash: requestHash,
          p_claim_token: claimToken,
        },
      );
    },
  };
}
