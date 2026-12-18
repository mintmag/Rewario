/**
 * Rewario — authenticated customer notification inbox API.
 *
 * All database reads and writes use the caller's JWT-scoped Supabase client.
 * RLS enforces row ownership; migration 043 limits updates to read/archive
 * columns. This endpoint never uses the service-role client.
 */
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { errorResponse, jsonResponse } from "../_shared/response.ts";
import { createSupabaseUserClient } from "../_shared/supabase.ts";
import {
  inboxUpdateForAction,
  parseInboxCommand,
  parseInboxPageParameters,
} from "../_shared/notification-inbox.ts";

const MAX_BODY_BYTES = 2048;
const SELECT_FIELDS = "id,title,message,category,action_url,related_entity_type,related_entity_id,is_read,read_at,is_archived,archived_at,created_at";

const handler = createEdgeHandler(async (request, context) => {
  const client = createSupabaseUserClient(request);
  await requireAuthenticatedUser(request, client);

  if (request.method === "GET") {
    const url = new URL(request.url);
    const page = parseInboxPageParameters(url.searchParams);
    let query = client.from("notification_inbox")
      .select(SELECT_FIELDS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(page.offset, page.offset + page.limit);

    if (!page.includeArchived) query = query.eq("is_archived", false);
    if (page.unreadOnly) query = query.eq("is_read", false);

    const result = await query;
    if (result.error) {
      return errorResponse("Your notification inbox could not be loaded.", {
        status: 503, code: "INBOX_READ_FAILED", requestId: context.requestId,
      });
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    const hasMore = rows.length > page.limit;
    return jsonResponse({
      success: true,
      message: "Notification inbox loaded.",
      data: {
        notifications: rows.slice(0, page.limit),
        pagination: {
          limit: page.limit,
          offset: page.offset,
          has_more: hasMore,
          next_offset: hasMore ? page.offset + page.limit : null,
        },
      },
      requestId: context.requestId,
    }, { requestId: context.requestId });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return errorResponse("Content-Type must be application/json.", {
      status: 415, code: "UNSUPPORTED_MEDIA_TYPE", requestId: context.requestId,
    });
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return errorResponse("The notification inbox request is too large.", {
      status: 413, code: "REQUEST_TOO_LARGE", requestId: context.requestId,
    });
  }
  let body: unknown;
  try { body = JSON.parse(raw); } catch {
    return errorResponse("The request body must contain valid JSON.", {
      status: 400, code: "INVALID_JSON", requestId: context.requestId,
    });
  }

  const command = parseInboxCommand(body);
  const now = new Date().toISOString();

  if (command.action === "mark_all_read") {
    const result = await client.from("notification_inbox")
      .update({ is_read: true, read_at: now })
      .eq("is_read", false)
      .eq("is_archived", false)
      .select("id");
    if (result.error) {
      return errorResponse("Unread notifications could not be updated.", {
        status: 503, code: "INBOX_UPDATE_FAILED", requestId: context.requestId,
      });
    }
    return jsonResponse({
      success: true,
      message: "Unread notifications marked as read.",
      data: { updated_count: Array.isArray(result.data) ? result.data.length : 0 },
      requestId: context.requestId,
    }, { requestId: context.requestId });
  }

  const result = await client.from("notification_inbox")
    .update(inboxUpdateForAction(command.action, now))
    .eq("id", command.notificationId)
    .select(SELECT_FIELDS)
    .maybeSingle();

  if (result.error) {
    return errorResponse("The notification could not be updated.", {
      status: 503, code: "INBOX_UPDATE_FAILED", requestId: context.requestId,
    });
  }
  if (!result.data) {
    return errorResponse("The notification was not found.", {
      status: 404, code: "NOTIFICATION_NOT_FOUND", requestId: context.requestId,
    });
  }
  return jsonResponse({
    success: true,
    message: "Notification updated.",
    data: { notification: result.data },
    requestId: context.requestId,
  }, { requestId: context.requestId });
}, {
  functionName: "notification-inbox",
  allowedMethods: ["GET", "POST"],
});

Deno.serve(handler);
