import {
  inboxUpdateForAction,
  parseInboxCommand,
  parseInboxPageParameters,
} from "./notification-inbox.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function expectThrow(run: () => unknown, message: string): void {
  let thrown = false;
  try { run(); } catch { thrown = true; }
  assert(thrown, message);
}

const id = "3b241101-e2bb-4255-8caf-4136c566a962";

Deno.test("inbox pagination defaults and bounds are deterministic", () => {
  const defaults = parseInboxPageParameters(new URLSearchParams());
  assert(defaults.limit === 20 && defaults.offset === 0, "Expected safe defaults.");
  const parsed = parseInboxPageParameters(new URLSearchParams(
    "limit=50&offset=100&include_archived=true&unread_only=true",
  ));
  assert(parsed.limit === 50 && parsed.offset === 100, "Expected requested page.");
  assert(parsed.includeArchived && parsed.unreadOnly, "Expected boolean filters.");
  expectThrow(() => parseInboxPageParameters(new URLSearchParams("limit=51")), "Oversized page must fail.");
  expectThrow(() => parseInboxPageParameters(new URLSearchParams("offset=-1")), "Negative offset must fail.");
  expectThrow(() => parseInboxPageParameters(new URLSearchParams("unread_only=yes")), "Invalid boolean must fail.");
});

Deno.test("inbox actions require exact allow-listed input", () => {
  assert(parseInboxCommand({ action: "mark_read", notification_id: id }).notificationId === id,
    "Expected valid notification command.");
  assert(parseInboxCommand({ action: "mark_all_read" }).action === "mark_all_read",
    "Expected bulk read command.");
  expectThrow(() => parseInboxCommand({ action: "delete", notification_id: id }), "Delete must not be supported.");
  expectThrow(() => parseInboxCommand({ action: "archive", notification_id: "not-a-uuid" }), "Invalid UUID must fail.");
  expectThrow(() => parseInboxCommand({ action: "mark_read", notification_id: id, user_id: id }),
    "Client-supplied identity must be rejected.");
  expectThrow(() => parseInboxCommand({ action: "mark_all_read", notification_id: id }),
    "Bulk command must reject an ID.");
});

Deno.test("inbox state changes never include content or ownership fields", () => {
  const now = "2026-12-18T12:00:00.000Z";
  const read = inboxUpdateForAction("mark_read", now);
  assert(read.is_read === true && read.read_at === now, "Read state must be timestamped.");
  const unread = inboxUpdateForAction("mark_unread", now);
  assert(unread.is_read === false && unread.read_at === null, "Unread state must clear timestamp.");
  const archived = inboxUpdateForAction("archive", now);
  assert(archived.is_archived === true && archived.archived_at === now, "Archive must be timestamped.");
  const unarchived = inboxUpdateForAction("unarchive", now);
  assert(unarchived.is_archived === false && unarchived.archived_at === null, "Unarchive must clear timestamp.");
  for (const patch of [read, unread, archived, unarchived]) {
    assert(Object.keys(patch).every((key) =>
      ["is_read", "read_at", "is_archived", "archived_at"].includes(key)),
    "State patch must not contain protected notification fields.");
  }
});
