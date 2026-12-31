import { createNotificationService } from "./services/notification.service.js";

function fixture() {
  return { auth: { getSession: async () => ({ data: { session: { access_token: "test-session-token" } }, error: null }) } };
}

Deno.test("notification service lists a bounded authenticated page", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url: new URL(url), options };
    return new Response(JSON.stringify({
      success: true,
      data: { notifications: [{ id: "n1" }], pagination: { has_more: true, next_offset: 20 } },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const service = createNotificationService({ supabase: fixture(), supabaseUrl: "https://project.supabase.co", fetchImpl });
  const page = await service.list({ limit: 20, offset: 0, unreadOnly: true });
  if (page.notifications.length !== 1 || page.pagination.next_offset !== 20) throw new Error("Expected validated page data.");
  if (captured.options.method !== "GET") throw new Error("Expected GET request.");
  if (captured.url.searchParams.get("unread_only") !== "true") throw new Error("Expected unread filter.");
  if (captured.options.headers.Authorization !== "Bearer test-session-token") throw new Error("Expected bearer session.");
  if (captured.options.credentials !== "omit" || captured.options.cache !== "no-store") throw new Error("Expected private no-store request.");
});

Deno.test("notification service sends only allow-listed update commands", async () => {
  let body;
  const fetchImpl = async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ success: true, data: { updated_count: 2 } }), { status: 200 });
  };
  const service = createNotificationService({ supabase: fixture(), supabaseUrl: "https://project.supabase.co", fetchImpl });
  await service.update("mark_all_read");
  if (body.action !== "mark_all_read" || "notification_id" in body) throw new Error("Unexpected mark-all-read payload.");
  let rejected = false;
  try { await service.update("delete_all"); } catch (error) { rejected = error instanceof TypeError; }
  if (!rejected) throw new Error("Unsupported notification actions must be rejected.");
});

Deno.test("notification service rejects unsafe origins and invalid page bounds", async () => {
  let unsafeRejected = false;
  try { createNotificationService({ supabase: fixture(), supabaseUrl: "http://attacker.example", fetchImpl: async () => new Response("{}") }); }
  catch (error) { unsafeRejected = error instanceof TypeError; }
  if (!unsafeRejected) throw new Error("Unsafe project origin must be rejected.");
  const service = createNotificationService({ supabase: fixture(), supabaseUrl: "https://project.supabase.co", fetchImpl: async () => new Response("{}") });
  let boundsRejected = false;
  try { await service.list({ limit: 500 }); } catch (error) { boundsRejected = error instanceof RangeError; }
  if (!boundsRejected) throw new Error("Out-of-range page size must be rejected.");
});
