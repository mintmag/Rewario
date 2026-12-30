/** Normalise inbound provider payloads into a bounded, channel-neutral message shape. */
export interface NormalizedInboundMessage {
  channel: "email" | "whatsapp";
  providerCode: "resend" | "meta_whatsapp";
  providerAccountId: string;
  externalContactId: string;
  contactDisplayName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  providerMessageId: string;
  direction: "inbound";
  messageType: "text";
  subject: string | null;
  messageText: string;
  providerTimestamp: string;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function boundedString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max
    ? value.trim()
    : null;
}

export function normalizeMetaWhatsAppInbound(body: unknown): NormalizedInboundMessage[] {
  const root = record(body);
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const result: NormalizedInboundMessage[] = [];
  for (const entryValue of entries) {
    const entry = record(entryValue);
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const changeValue of changes) {
      const change = record(changeValue);
      if (change.field !== "messages") continue;
      const value = record(change.value);
      const metadata = record(value.metadata);
      const phoneNumberId = boundedString(metadata.phone_number_id, 30);
      if (!phoneNumberId || !/^\d{5,30}$/.test(phoneNumberId)) continue;
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const contactById = new Map<string, string>();
      for (const contactValue of contacts) {
        const contact = record(contactValue);
        const profile = record(contact.profile);
        const waId = boundedString(contact.wa_id, 32);
        const name = boundedString(profile.name, 120);
        if (waId && name) contactById.set(waId, name);
      }
      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const messageValue of messages) {
        const message = record(messageValue);
        const id = boundedString(message.id, 255);
        const from = boundedString(message.from, 32);
        const timestamp = boundedString(message.timestamp, 32);
        const text = record(message.text);
        const messageText = boundedString(text.body, 10000);
        if (
          message.type !== "text" || !id?.startsWith("wamid") ||
          !from || !/^\d{7,20}$/.test(from) || !timestamp ||
          !/^\d{9,12}$/.test(timestamp) || !messageText
        ) continue;
        const date = new Date(Number(timestamp) * 1000);
        if (Number.isNaN(date.getTime())) continue;
        result.push({
          channel: "whatsapp",
          providerCode: "meta_whatsapp",
          providerAccountId: phoneNumberId,
          externalContactId: from,
          contactDisplayName: contactById.get(from) ?? null,
          contactEmail: null,
          contactPhone: "+" + from,
          providerMessageId: id,
          direction: "inbound",
          messageType: "text",
          subject: null,
          messageText,
          providerTimestamp: date.toISOString(),
        });
        if (result.length >= 100) return result;
      }
    }
  }
  return result;
}

/** Only clear, customer-authored commands change the support-channel preference. */
export function classifyWhatsAppSupportPreferenceCommand(value: string): "opted_out" | "opted_in" | null {
  const command = value.normalize("NFKC").trim().toUpperCase()
    .replace(/[.!?,;:]+$/g, "").replace(/\\s+/g, " ");
  const stop = new Set([
    "STOP", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REMOVE",
    "DO NOT MESSAGE ME", "DON'T MESSAGE ME", "DO NOT CONTACT ME",
    "STOP MESSAGING ME", "PLEASE STOP", "PLEASE STOP MESSAGING ME",
    "NO MORE MESSAGES", "NO MORE WHATSAPP MESSAGES",
  ]);
  const start = new Set(["START", "UNSTOP", "SUBSCRIBE", "RESUME"]);
  if (stop.has(command)) return "opted_out";
  if (start.has(command)) return "opted_in";
  return null;
}

/** Standard SMS opt-out keywords; provider adapters must pass only authenticated inbound SMS text. */
export function classifySmsPreferenceCommand(value: string): "opted_out" | "opted_in" | null {
  const command = value.normalize("NFKC").trim().toUpperCase()
    .replace(/[.!?,;:]+$/g, "").replace(/\\s+/g, " ");
  const stop = new Set(["STOP", "STOP ALL", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"]);
  const start = new Set(["START", "UNSTOP", "SUBSCRIBE", "RESUME"]);
  if (stop.has(command)) return "opted_out";
  if (start.has(command)) return "opted_in";
  return null;
}
