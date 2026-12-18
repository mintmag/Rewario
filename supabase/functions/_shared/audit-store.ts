/**
 * Rewario — Persistent audit-log adapter.
 *
 * Server-side only. Construct with a service-role Supabase client inside
 * an Edge Function after actor identity and request context are established.
 * Never accept actor identity or trusted proxy metadata directly from a client.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { AuditRecord } from "./audit.ts";

type RpcResult = {
  data: unknown;
  error: { message?: string } | null;
};

export interface AuditStore {
  append(record: AuditRecord): Promise<string>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Keep this aligned with private.audit_payload_is_safe() in migration 022.
// The SQL function rejects these key names regardless of their values.
const PROHIBITED_METADATA_KEY =
  /(^|_)(password|passwd|pin|secret|token|api_key|apikey|authorization|cookie|private_message|redemption_code|credential|card_number|cvv)(_|$)/i;

function stripProhibitedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripProhibitedKeys);
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (PROHIBITED_METADATA_KEY.test(key)) continue;
    output[key] = stripProhibitedKeys(child);
  }
  return output;
}

function actorUserId(record: AuditRecord): string | null {
  const actor = record.actor;
  if (
    !["customer", "super_admin", "admin", "staff"].includes(actor.type) ||
    typeof actor.id !== "string" ||
    !UUID_PATTERN.test(actor.id)
  ) {
    return null;
  }
  return actor.id;
}

function actorReference(record: AuditRecord): string | null {
  const id = record.actor.id?.trim();
  if (!id) return null;
  return actorUserId(record) ? null : id;
}

function buildActorScope(record: AuditRecord): Record<string, unknown> {
  const scope: Record<string, unknown> = {};
  if (record.actor.countryCode) scope.countryCode = record.actor.countryCode;
  if (record.actor.stateId) scope.stateId = record.actor.stateId;
  if (record.actor.cityId) scope.cityId = record.actor.cityId;
  return scope;
}

function buildMetadata(record: AuditRecord): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    schemaVersion: record.schemaVersion,
    severity: record.severity,
    changes: record.changes,
  };

  // Keep only non-sensitive request diagnostics. IP addresses and user-agent
  // strings are intentionally omitted; request IDs are stored in dedicated columns.
  if (record.request?.method || record.request?.path) {
    metadata.request = {
      ...(record.request.method ? { method: record.request.method } : {}),
      ...(record.request.path ? { path: record.request.path } : {}),
    };
  }

  Object.assign(metadata, record.metadata);
  return stripProhibitedKeys(metadata) as Record<string, unknown>;
}

/**
 * Appends a validated audit record through the restricted database RPC.
 * The UUID returned by PostgreSQL is the canonical persisted event ID.
 */
export function createSupabaseAuditStore(
  client: SupabaseClient,
): AuditStore {
  return {
    async append(record: AuditRecord): Promise<string> {
      const resource = record.resource;
      const args = {
        p_event_category: record.category,
        p_action: record.action,
        p_actor_type: record.actor.type,
        p_actor_user_id: actorUserId(record),
        p_actor_reference: actorReference(record),
        p_actor_role_snapshot: record.actor.role ?? null,
        p_actor_scope_snapshot: buildActorScope(record),
        p_target_type: resource?.type ?? null,
        p_target_id: resource?.id ?? null,
        p_related_entity_type: null,
        p_related_entity_id: null,
        p_result: record.outcome,
        p_request_id: record.request?.requestId ?? null,
        p_correlation_id: record.request?.correlationId ?? null,
        p_idempotency_key: null,
        p_action_description: record.description,
        p_metadata: buildMetadata(record),
        p_occurred_at: record.occurredAt,
      };

      const result = await client.rpc(
        "append_audit_log",
        args as never,
      ) as unknown as RpcResult;

      if (result.error) {
        // Avoid leaking SQL, payload or infrastructure details.
        throw new Error("Persistent audit append failed.");
      }

      if (
        typeof result.data !== "string" ||
        !UUID_PATTERN.test(result.data)
      ) {
        throw new Error("Persistent audit store returned an invalid event ID.");
      }

      return result.data;
    },
  };
}
