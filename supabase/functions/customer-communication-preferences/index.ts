/** Customer-owned communication preference centre.
 * Contact identifiers are derived only from verified Supabase Auth fields.
 * The browser cannot nominate another user or alter provider/contact routing.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { successResponse } from "../_shared/response.ts";

const POLICY = { name: "customer-communication-preferences", limit: 30, windowSeconds: 900 };
const PURPOSES = new Set(["support", "marketing"]);
type Channel = "email" | "whatsapp";
type Purpose = "support" | "marketing";
type Status = "opted_in" | "opted_out";

function optionalEnv(name: string): string {
  return Deno.env.get(name)?.trim() ?? "";
}
function json(status: number, message: string) {
  return new Response(JSON.stringify({ success: false, message }), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function maskEmail(value: string): string {
  const [local, domain] = value.split("@");
  if (!local || !domain) return "Verified email";
  return (local.length < 3 ? local[0] + "••" : local.slice(0, 2) + "•••") + "@" + domain;
}
function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length < 7 ? "Verified phone" : "+" + digits.slice(0, 3) + "••••" + digits.slice(-3);
}
function verifiedContacts(user: Record<string, unknown>) {
  const email = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  const emailConfirmed = typeof user.email_confirmed_at === "string" && !!user.email_confirmed_at;
  const phone = typeof user.phone === "string" ? user.phone.trim() : "";
  const phoneConfirmed = typeof user.phone_confirmed_at === "string" && !!user.phone_confirmed_at;
  const emailAccount = optionalEnv("RESEND_SUPPORT_FROM_EMAIL").toLowerCase();
  const whatsappAccount = optionalEnv("META_WHATSAPP_PHONE_NUMBER_ID");
  const phoneDigits = phone.replace(/\D/g, "");
  return {
    email: {
      available: !!(email && emailConfirmed && emailAccount),
      providerCode: "resend",
      providerAccountId: emailAccount,
      externalContactId: email,
      label: email ? maskEmail(email) : "No verified email address",
    },
    whatsapp: {
      available: !!(phone && phoneConfirmed && /^\+?[1-9]\d{6,19}$/.test(phone) && whatsappAccount && /^\d{7,20}$/.test(phoneDigits)),
      providerCode: "meta_whatsapp",
      providerAccountId: whatsappAccount,
      externalContactId: phoneDigits,
      label: phone ? maskPhone(phone) : "No verified phone number",
    },
  };
}
async function loadPreferences(service: ReturnType<typeof createSupabaseServiceRoleClient>, channel: Channel, identity: { providerCode: string; providerAccountId: string; externalContactId: string }) {
  const result = await service.from("communication_channel_preferences")
    .select("purpose,preference_status,effective_at")
    .eq("channel", channel).eq("provider_code", identity.providerCode)
    .eq("provider_account_id", identity.providerAccountId)
    .eq("external_contact_id", identity.externalContactId)
    .in("purpose", ["support", "marketing"]);
  if (result.error) throw new Error("Your communication preferences could not be loaded.");
  const values: Record<string, { status: string; updatedAt: string }> = {
    support: { status: "not_set", updatedAt: "" },
    marketing: { status: "not_set", updatedAt: "" },
  };
  for (const row of result.data ?? []) {
    if (PURPOSES.has(row.purpose) && (row.preference_status === "opted_in" || row.preference_status === "opted_out")) {
      values[row.purpose] = { status: row.preference_status, updatedAt: row.effective_at };
    }
  }
  return values;
}
const handler = createEdgeHandler(async (request, context) => {
  const authClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, authClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });
  const identity = verifiedContacts(user as unknown as Record<string, unknown>);

  if (request.method === "GET") {
    const [email, whatsapp] = await Promise.all([
      identity.email.available ? loadPreferences(service, "email", identity.email) : Promise.resolve(null),
      identity.whatsapp.available ? loadPreferences(service, "whatsapp", identity.whatsapp) : Promise.resolve(null),
    ]);
    return successResponse({
      channels: {
        email: { available: identity.email.available, contact: identity.email.label, preferences: email },
        whatsapp: { available: identity.whatsapp.available, contact: identity.whatsapp.label, preferences: whatsapp },
        sms: { available: false, contact: null, preferences: null },
      },
      essentialNotices: "Gift receipts, delivery updates, payment and security notices, and one-time passcodes are managed separately.",
    }, "Your communication preferences are ready.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > 4096) return json(413, "That preference update is too large.");
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) throw new Error();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, "Choose a valid communication preference.");
  }

  const channel = body.channel;
  const purpose = body.purpose;
  const status = body.status;
  if ((channel !== "email" && channel !== "whatsapp") ||
      (purpose !== "support" && purpose !== "marketing") ||
      (status !== "opted_in" && status !== "opted_out")) {
    return json(400, "Choose a valid channel, purpose and preference.");
  }
  const contact = identity[channel];
  if (!contact.available) return json(409, "This channel is not available for your verified account details.");
  const eventKey = "customer-portal:" + user.id + ":" + crypto.randomUUID();
  const recorded = await service.rpc("record_communication_channel_preference", {
    p_channel: channel,
    p_provider_code: contact.providerCode,
    p_provider_account_id: contact.providerAccountId,
    p_external_contact_id: contact.externalContactId,
    p_purpose: purpose as Purpose,
    p_event_type: status as Status,
    p_event_source: "customer_portal",
    p_event_key: eventKey,
    p_event_at: new Date().toISOString(),
    p_evidence_reference: "authenticated-customer-preference-centre",
    p_actor_user_id: user.id,
  });
  if (recorded.error) throw new Error("Your preference could not be saved. Please try again.");
  return successResponse({ channel, purpose, status, recorded: recorded.data === true }, "Your preference has been updated.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "customer-communication-preferences", allowedMethods: ["GET", "POST"] });

Deno.serve(handler);
