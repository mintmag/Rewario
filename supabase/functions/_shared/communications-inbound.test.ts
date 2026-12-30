import {
  normalizeMetaWhatsAppInbound,
  classifyWhatsAppSupportPreferenceCommand,
  classifySmsPreferenceCommand,
  type NormalizedInboundMessage,
} from "./communications-inbound.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Meta webhook normalizer extracts inbound text without trusting profile identity", () => {
  const messages = normalizeMetaWhatsAppInbound({
    entry: [{
      id: "business-account-1",
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: "12345678901" },
          contacts: [{ wa_id: "2348012345678", profile: { name: "Ada" } }],
          messages: [{
            id: "wamid.inbound.123",
            from: "2348012345678",
            timestamp: "1798500000",
            type: "text",
            text: { body: "Please help me with my gift." },
          }],
        },
      }],
    }],
  });
  assert(messages.length === 1, "Expected one inbound message.");
  const message: NormalizedInboundMessage = messages[0];
  assert(message.channel === "whatsapp" && message.providerCode === "meta_whatsapp",
    "Channel/provider must be fixed by the normalizer.");
  assert(message.providerAccountId === "12345678901", "Phone number ID must be retained.");
  assert(message.externalContactId === "2348012345678", "WhatsApp sender ID must be retained.");
  assert(message.contactDisplayName === "Ada", "Display name should be optional provider metadata.");
  assert(message.messageText === "Please help me with my gift.", "Text body must be extracted.");
  assert(message.providerMessageId === "wamid.inbound.123", "Provider message ID must be retained.");
});

Deno.test("Meta webhook normalizer ignores statuses, malformed entries and unsupported payloads", () => {
  const result = normalizeMetaWhatsAppInbound({
    entry: [{
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: "12345678901" },
          statuses: [{ id: "wamid.status", status: "delivered" }],
          messages: [{ id: "wamid.image", from: "2348012345678", type: "image", timestamp: "1798500000" }],
        },
      }],
    }],
  });
  assert(result.length === 0, "Non-text media is intentionally not ingested as text.");
  assert(normalizeMetaWhatsAppInbound({ entry: "invalid" }).length === 0,
    "Malformed event must produce no messages.");
});

Deno.test("Meta webhook normalizer bounds untrusted provider text and identifiers", () => {
  const result = normalizeMetaWhatsAppInbound({
    entry: [{
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: "12345678901" },
          messages: [{
            id: "wamid.long",
            from: "2348012345678",
            timestamp: "1798500000",
            type: "text",
            text: { body: "x".repeat(10001) },
          }],
        },
      }],
    }],
  });
  assert(result.length === 0, "Oversized text must be rejected.");
});

Deno.test("WhatsApp support opt-out and opt-in commands are exact and conservative", () => {
  for (const value of ["STOP", "stop.", "UNSUBSCRIBE", "Cancel!", "DO NOT MESSAGE ME", "Please stop messaging me"]) {
    assert(classifyWhatsAppSupportPreferenceCommand(value) === "opted_out", "Expected opt-out command: " + value);
  }
  for (const value of ["START", "unstop", "SUBSCRIBE", "resume."]) {
    assert(classifyWhatsAppSupportPreferenceCommand(value) === "opted_in", "Expected opt-in command: " + value);
  }
  for (const value of ["Please stop the delivery", "I cannot start the app", "STOP by tomorrow", "Thanks"]) {
    assert(classifyWhatsAppSupportPreferenceCommand(value) === null, "Ordinary conversation must not change preference: " + value);
  }
});

Deno.test("SMS preference commands use exact standard keywords and ignore ordinary language", () => {
  for (const value of ["STOP", "stop.", "STOP ALL", "STOPALL", "UNSUBSCRIBE", "Cancel!", "END", "QUIT"]) {
    assert(classifySmsPreferenceCommand(value) === "opted_out", "Expected SMS opt-out command: " + value);
  }
  for (const value of ["START", "unstop", "SUBSCRIBE", "resume."]) {
    assert(classifySmsPreferenceCommand(value) === "opted_in", "Expected SMS opt-in command: " + value);
  }
  for (const value of ["Please stop the delivery", "I cannot start the app", "STOP by tomorrow", "Thanks"]) {
    assert(classifySmsPreferenceCommand(value) === null, "Ordinary SMS must not change preference: " + value);
  }
});
