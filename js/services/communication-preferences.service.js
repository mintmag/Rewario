const ENDPOINT = "/functions/v1/customer-communication-preferences";
const CHANNELS = new Set(["email", "whatsapp"]);
const PURPOSES = new Set(["support", "marketing"]);
const STATUSES = new Set(["opted_in", "opted_out"]);

function validateOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("A valid Supabase project URL is required."); }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash) {
    throw new TypeError("The Supabase project URL must be a valid HTTPS origin.");
  }
  return url.origin;
}
export function createCommunicationPreferencesService({ supabase, supabaseUrl, fetchImpl = globalThis.fetch } = {}) {
  if (!supabase?.auth?.getSession) throw new TypeError("The authenticated Supabase client is required.");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const origin = validateOrigin(supabaseUrl);
  async function request(method, body) {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data?.session?.access_token) throw new Error("Your session could not be verified. Please sign in again.");
    const response = await fetchImpl(origin + ENDPOINT, {
      method,
      headers: { Authorization: "Bearer " + data.session.access_token, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      credentials: "omit",
    });
    let payload;
    try { payload = await response.json(); } catch { throw new Error("The preference service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true || !payload?.data) {
      throw new Error(typeof payload?.message === "string" ? payload.message : "Your communication preference request failed.");
    }
    return payload.data;
  }
  return Object.freeze({
    async load() {
      const data = await request("GET");
      if (!data.channels || !data.channels.email || !data.channels.whatsapp || !data.channels.sms) {
        throw new Error("The preference service returned an incomplete response.");
      }
      return data;
    },
    async update({ channel, purpose, status } = {}) {
      if (!CHANNELS.has(channel) || !PURPOSES.has(purpose) || !STATUSES.has(status)) {
        throw new TypeError("Choose a valid channel, purpose and preference.");
      }
      return request("POST", { channel, purpose, status });
    },
  });
}
