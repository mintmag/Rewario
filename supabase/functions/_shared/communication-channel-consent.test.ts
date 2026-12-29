import { evaluateCommunicationDelivery } from "./communication-channel-consent.ts";

function clientFor(data: unknown = null, error: unknown = null) {
  const filters: Record<string, unknown> = {};
  const query = {
    select() { return this; },
    eq(key: string, value: unknown) { filters[key] = value; return this; },
    maybeSingle: async () => ({ data, error }),
  };
  return {
    filters,
    client: { from: (_table: string) => query },
  };
}
const identity = {
  channel: "email" as const,
  providerCode: "resend",
  providerAccountId: "support@rewario.com",
  externalContactId: "customer@example.com",
};

Deno.test("support delivery allows a customer-initiated thread with no recorded opt-out", async () => {
  const { client } = clientFor();
  const result = await evaluateCommunicationDelivery(client, { ...identity, purpose: "support" });
  if (!result.allowed || result.reason !== "no_support_opt_out") throw new Error("Expected support reply to remain available without an opt-out.");
});

Deno.test("support opt-out blocks only the matching channel, provider account, contact and purpose", async () => {
  const { client, filters } = clientFor({ preference_status: "opted_out" });
  const result = await evaluateCommunicationDelivery(client, { ...identity, purpose: "support" });
  if (result.allowed || result.reason !== "opted_out") throw new Error("Support opt-out was not enforced.");
  if (filters.channel !== "email" || filters.provider_account_id !== identity.providerAccountId ||
      filters.external_contact_id !== identity.externalContactId || filters.purpose !== "support") {
    throw new Error("Preference lookup was not scoped to the exact communication identity.");
  }
});

Deno.test("marketing delivery denies absent consent and permits only explicit opt-in", async () => {
  const absent = await evaluateCommunicationDelivery(clientFor().client, { ...identity, purpose: "marketing" });
  if (absent.allowed || absent.reason !== "missing_marketing_consent") throw new Error("Marketing without a recorded opt-in must be denied.");
  const optedIn = await evaluateCommunicationDelivery(clientFor({ preference_status: "opted_in" }).client, { ...identity, purpose: "marketing" });
  if (!optedIn.allowed || optedIn.reason !== "explicit_opt_in") throw new Error("Explicit marketing opt-in should permit delivery.");
  const optedOut = await evaluateCommunicationDelivery(clientFor({ preference_status: "opted_out" }).client, { ...identity, purpose: "marketing" });
  if (optedOut.allowed || optedOut.reason !== "opted_out") throw new Error("Marketing opt-out must be enforced.");
});

Deno.test("preference lookup failures fail closed for support and marketing", async () => {
  for (const purpose of ["support", "marketing"] as const) {
    const result = await evaluateCommunicationDelivery(clientFor(null, new Error("database unavailable")).client, { ...identity, purpose });
    if (result.allowed || result.reason !== "lookup_failed") throw new Error(purpose + " lookup failure must block delivery.");
  }
});

Deno.test("essential transactional notices and OTPs are outside optional preference controls", async () => {
  const brokenClient = { from() { throw new Error("must not query optional consent ledger"); } };
  const result = await evaluateCommunicationDelivery(brokenClient, { ...identity, purpose: "essential" });
  if (!result.allowed || result.reason !== "essential") throw new Error("Essential delivery must remain independent of support/marketing preferences.");
});

Deno.test("unknown preference states fail closed", async () => {
  const result = await evaluateCommunicationDelivery(clientFor({ preference_status: "pending" }).client, { ...identity, purpose: "support" });
  if (result.allowed || result.reason !== "invalid_preference") throw new Error("Unknown consent state must not authorize a support send.");
});
