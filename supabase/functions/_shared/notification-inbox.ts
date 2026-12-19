/**
 * Rewario — Customer notification inbox contract.
 * Validation is deliberately independent of Supabase so the request
 * contract can be regression-tested without database credentials.
 */
import { ValidationError } from "./validation.ts";

export const INBOX_PAGE_SIZE_DEFAULT = 20;
export const INBOX_PAGE_SIZE_MAX = 50;
export const INBOX_OFFSET_MAX = 10000;

export type InboxAction =
  | "mark_read"
  | "mark_unread"
  | "archive"
  | "unarchive"
  | "mark_all_read";

export interface InboxCommand {
  action: InboxAction;
  notificationId?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseInboxPageParameters(params: URLSearchParams): {
  limit: number;
  offset: number;
  includeArchived: boolean;
  unreadOnly: boolean;
} {
  const rawLimit = params.get("limit");
  const rawOffset = params.get("offset");
  const rawArchived = params.get("include_archived");
  const rawUnread = params.get("unread_only");

  if (rawArchived !== null && rawArchived !== "true" && rawArchived !== "false") {
    throw new ValidationError("include_archived must be true or false.");
  }
  if (rawUnread !== null && rawUnread !== "true" && rawUnread !== "false") {
    throw new ValidationError("unread_only must be true or false.");
  }

  const limit = rawLimit === null ? INBOX_PAGE_SIZE_DEFAULT : Number(rawLimit);
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > INBOX_PAGE_SIZE_MAX) {
    throw new ValidationError("limit must be an integer between 1 and 50.");
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > INBOX_OFFSET_MAX) {
    throw new ValidationError("offset must be an integer between 0 and 10000.");
  }

  return {
    limit,
    offset,
    includeArchived: rawArchived === "true",
    unreadOnly: rawUnread === "true",
  };
}

export function parseInboxCommand(value: unknown): InboxCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("A valid notification inbox action is required.");
  }
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "action" && key !== "notification_id")) {
    throw new ValidationError("The notification inbox request contains unsupported fields.");
  }
  const action = body.action;
  const allowed: readonly string[] = [
    "mark_read", "mark_unread", "archive", "unarchive", "mark_all_read",
  ];
  if (typeof action !== "string" || !allowed.includes(action)) {
    throw new ValidationError("The requested notification inbox action is not supported.");
  }
  if (action === "mark_all_read") {
    if (body.notification_id !== undefined) {
      throw new ValidationError("mark_all_read does not accept a notification_id.");
    }
    return { action };
  }
  if (typeof body.notification_id !== "string" || !UUID_PATTERN.test(body.notification_id)) {
    throw new ValidationError("A valid notification_id is required.");
  }
  return { action: action as InboxAction, notificationId: body.notification_id };
}

export function inboxUpdateForAction(
  action: InboxAction,
  now: string,
): Record<string, boolean | string | null> {
  switch (action) {
    case "mark_read":
      return { is_read: true, read_at: now };
    case "mark_unread":
      return { is_read: false, read_at: null };
    case "archive":
      return { is_archived: true, archived_at: now };
    case "unarchive":
      return { is_archived: false, archived_at: null };
    case "mark_all_read":
      return { is_read: true, read_at: now };
  }
}
