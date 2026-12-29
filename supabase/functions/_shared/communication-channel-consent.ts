/**
 * Purpose-scoped delivery enforcement for optional customer communications.
 * Essential/transactional notices deliberately do not use this ledger.
 */
export type CommunicationChannel = "email" | "sms" | "whatsapp";
export type CommunicationPurpose = "support" | "marketing" | "essential";
export type ConsentDecision =
  | { allowed: true; reason: "essential" | "no_support_opt_out" | "explicit_opt_in" }
  | { allowed: false; reason: "opted_out" | "missing_marketing_consent" | "lookup_failed" | "invalid_preference" };

type PreferenceClient = {
  from: (table: "communication_channel_preferences") => any;
};

export async function evaluateCommunicationDelivery(
  client: PreferenceClient,
  input: {
    channel: CommunicationChannel;
    purpose: CommunicationPurpose;
    providerCode: string;
    providerAccountId: string;
    externalContactId: string;
  },
): Promise<ConsentDecision> {
  if (input.purpose === "essential") {
    return { allowed: true, reason: "essential" };
  }
  if (!input.providerCode || !input.providerAccountId || !input.externalContactId) {
    return { allowed: false, reason: "lookup_failed" };
  }

  let result: { data: { preference_status?: string } | null; error: unknown };
  try {
    result = await client.from("communication_channel_preferences")
      .select("preference_status")
      .eq("channel", input.channel)
      .eq("provider_code", input.providerCode)
      .eq("provider_account_id", input.providerAccountId)
      .eq("external_contact_id", input.externalContactId)
      .eq("purpose", input.purpose)
      .maybeSingle();
  } catch {
    return { allowed: false, reason: "lookup_failed" };
  }

  if (result.error) return { allowed: false, reason: "lookup_failed" };
  const status = result.data?.preference_status;
  if (input.purpose === "marketing") {
    return status === "opted_in"
      ? { allowed: true, reason: "explicit_opt_in" }
      : { allowed: false, reason: status === "opted_out" ? "opted_out" : "missing_marketing_consent" };
  }
  if (status === "opted_out") return { allowed: false, reason: "opted_out" };
  if (status === undefined || status === "opted_in") {
    // Support replies are only invoked from a customer-initiated support thread.
    return { allowed: true, reason: "no_support_opt_out" };
  }
  return { allowed: false, reason: "invalid_preference" };
}
