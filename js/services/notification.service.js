const ENDPOINT = "/functions/v1/notification-inbox";
const ACTIONS = new Set(["mark_all_read", "mark_read", "mark_unread", "archive", "unarchive"]);

function validateOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("A valid Supabase project URL is required."); }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) {
    throw new TypeError("The Supabase project URL must be a valid HTTPS origin.");
  }
  return url.origin;
}

function validatePage(payload) {
  const data = payload?.data;
  if (!payload?.success || !data || !Array.isArray(data.notifications)) {
    throw new Error("The notification service returned an invalid response.");
  }
  const pagination = data.pagination ?? {};
  return {
    notifications: data.notifications,
    pagination: {
      has_more: pagination.has_more === true,
      next_offset: Number.isInteger(pagination.next_offset) ? pagination.next_offset : null,
    },
  };
}

/**
 * Authenticated notification inbox client. The browser only uses the
 * current user's access token; row ownership and update permissions remain
 * enforced by Supabase RLS and the Edge Function.
 */
export function createNotificationService({ supabase, supabaseUrl, fetchImpl = globalThis.fetch } = {}) {
  if (!supabase?.auth?.getSession) throw new TypeError("The authenticated Supabase client is required.");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const origin = validateOrigin(supabaseUrl);

  async function request(method, params = {}, body) {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.access_token) {
      throw new Error("Your session could not be verified. Please sign in again.");
    }
    const url = new URL(origin + ENDPOINT);
    if (method === "GET") {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      }
    }
    const response = await fetchImpl(url.href, {
      method,
      headers: {
        Authorization: "Bearer " + data.session.access_token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      credentials: "omit",
    });
    let payload;
    try { payload = await response.json(); } catch {
      throw new Error("The notification service returned an unreadable response.");
    }
    if (!response.ok || payload?.success === false) {
      throw new Error(typeof payload?.message === "string" ? payload.message : "The notification request failed.");
    }
    return payload;
  }

  return Object.freeze({
    async list({ limit = 20, offset = 0, unreadOnly = false, includeArchived = false } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
          !Number.isInteger(offset) || offset < 0 || offset > 10000) {
        throw new RangeError("Notification page parameters are outside the permitted range.");
      }
      return validatePage(await request("GET", {
        limit, offset, unread_only: Boolean(unreadOnly), include_archived: Boolean(includeArchived),
      }));
    },
    async update(action, notificationId) {
      if (!ACTIONS.has(action)) throw new TypeError("Unsupported notification action.");
      if (action === "mark_all_read") {
        if (notificationId !== undefined) throw new TypeError("A notification ID is not used for mark-all-read.");
      } else if (typeof notificationId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notificationId)) {
        throw new TypeError("A valid notification ID is required.");
      }
      return request("POST", {}, { action, ...(notificationId ? { notification_id: notificationId } : {}) });
    },
  });
}
