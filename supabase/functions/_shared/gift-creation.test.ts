import {
  createGiftReference,
  createUnissuedCredentialHash,
  parseGiftDraftInput as parseGiftDraftInputRaw,
} from "./gift-creation.ts";

function parseGiftDraftInput(
  value: Record<string, unknown>,
  nowMs = Date.now(),
) {
  return parseGiftDraftInputRaw({
    recipient_email: "recipient@example.com",
    recipient_whatsapp_phone: "+2348012345678",
    recipient_sms_phone: "+2348098765432",
    ...(value.design_id ? {} : {
      card_design: {
        theme: "elegant", palette: "champagne", elements: [],
        heart_placement: "balanced", heart_count: 0, rose_count: 0, rose_scale: 1,
      },
    }),
    ...value,
  }, nowMs);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertThrows(operation: () => unknown, message: string): void {
  let thrown = false;
  try {
    operation();
  } catch {
    thrown = true;
  }
  assert(thrown, message);
}

Deno.test("gift draft parses exact NGN decimal strings into minor units", () => {
  const input = parseGiftDraftInput({
    amount: "59000.50",
    sender_message: "A heartfelt message",
  });

  assert(input.amount.amountMinor === 5_900_050n, "Expected exact NGN minor units.");
  assert(input.amountDecimal === "59000.50", "Expected exact decimal representation.");
  assert(input.senderDisplayMode === "named", "Named display should be the default.");
});

Deno.test("gift draft preserves separate WhatsApp and SMS destinations", () => {
  const input = parseGiftDraftInput({
    amount: "1000",
    sender_message: "Enjoy this gift.",
    recipient_whatsapp_phone: "+2348012345678",
    recipient_sms_phone: "+2348098765432",
  });

  assert(input.recipientWhatsappPhone === "+2348012345678", "WhatsApp destination changed.");
  assert(input.recipientSmsPhone === "+2348098765432", "SMS destination changed.");
});

Deno.test("gift draft supports anonymous and company display rules", () => {
  const anonymous = parseGiftDraftInput({
    amount: "1000",
    sender_message: "A surprise.",
    sender_display_mode: "anonymous",
  });
  const company = parseGiftDraftInput({
    amount: "1000",
    sender_message: "Thank you.",
    sender_display_mode: "company",
    company_name: "Example Limited",
    company_logo_url: "https://example.com/logo.png",
  });

  assert(anonymous.senderDisplayMode === "anonymous", "Anonymous mode was not retained.");
  assert(company.companyName === "Example Limited", "Company name was not retained.");
  assert(company.companyLogoUrl === "https://example.com/logo.png", "Company logo URL was not retained.");
});

Deno.test("gift draft rejects unknown identity, payment and status fields", () => {
  assertThrows(
    () => parseGiftDraftInput({
      amount: "1000",
      sender_message: "Hello.",
      sender_user_id: "attacker-controlled",
    }),
    "Untrusted sender identity must be rejected.",
  );
  assertThrows(
    () => parseGiftDraftInput({
      amount: "1000",
      sender_message: "Hello.",
      payment_transaction_id: "fake-payment",
      status: "paid",
    }),
    "Client-controlled payment and status fields must be rejected.",
  );
});

Deno.test("gift draft rejects invalid amounts, display combinations and non-HTTPS logos", () => {
  assertThrows(
    () => parseGiftDraftInput({ amount: "0", sender_message: "Hello." }),
    "Zero-value gifts must be rejected.",
  );
  assertThrows(
    () => parseGiftDraftInput({
      amount: "10.999",
      sender_message: "Hello.",
    }),
    "Excess NGN decimal precision must be rejected.",
  );
  assertThrows(
    () => parseGiftDraftInput({
      amount: "10",
      sender_message: "Hello.",
      sender_display_mode: "company",
    }),
    "Company mode must require a company name.",
  );
  assertThrows(
    () => parseGiftDraftInput({
      amount: "10",
      sender_message: "Hello.",
      sender_display_mode: "company",
      company_name: "Example",
      company_logo_url: "http://example.com/logo.png",
    }),
    "Company logos must use HTTPS.",
  );
});

Deno.test("gift draft requires future scheduled delivery with an explicit timezone", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const valid = parseGiftDraftInput({
    amount: "10",
    sender_message: "Hello.",
    scheduled_delivery_at: "2026-12-20T10:00:00+01:00",
  }, now);

  assert(
    valid.scheduledDeliveryAt === "2026-12-20T09:00:00.000Z",
    "Scheduled time should be normalised to UTC.",
  );

  assertThrows(
    () => parseGiftDraftInput({
      amount: "10",
      sender_message: "Hello.",
      scheduled_delivery_at: "2026-12-17T10:00:00Z",
    }, now),
    "Past scheduled delivery must be rejected.",
  );
});

Deno.test("gift reference is stable and opaque for a given idempotency hash", () => {
  const hash = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
  const first = createGiftReference(hash);
  const second = createGiftReference(hash);

  assert(first === second, "Gift reference must be deterministic.");
  assert(first.length === 32, "Gift reference must meet the database length constraint.");
  assert(first.startsWith("RW"), "Gift reference must use the Rewario prefix.");
});

Deno.test("draft credential hashes are one-way SHA-256 digests", async () => {
  const first = await createUnissuedCredentialHash();
  const second = await createUnissuedCredentialHash();

  assert(/^[a-f0-9]{64}$/.test(first), "Credential hash must be a SHA-256 hex digest.");
  assert(first !== second, "Independent draft credentials must be random.");
});

Deno.test("recipient notification consent is explicit and channel destinations remain separate", () => {
  const noConsent = parseGiftDraftInput({
    amount: "1000",
    sender_message: "A gift.",
    recipient_email: "recipient@example.com",
    recipient_whatsapp_phone: "+2348012345678",
    recipient_sms_phone: "+2348098765432",
  });
  assert(noConsent.recipientNotificationConsent === false, "Notification consent must default to false.");

  const consented = parseGiftDraftInput({
    amount: "1000",
    sender_message: "A gift.",
    recipient_email: "recipient@example.com",
    recipient_whatsapp_phone: "+2348012345678",
    recipient_sms_phone: "+2348098765432",
    recipient_notification_consent: true,
  });
  assert(consented.recipientNotificationConsent, "Explicit recipient consent was not retained.");
  assert(consented.recipientEmail === "recipient@example.com", "Recipient email was changed.");
  assert(consented.recipientWhatsappPhone === "+2348012345678", "WhatsApp destination was changed.");
  assert(consented.recipientSmsPhone === "+2348098765432", "SMS destination was changed.");
});

Deno.test("recipient notification consent rejects invalid or destination-free attestations", () => {
  assertThrows(
    () => parseGiftDraftInput({
      amount: "1000",
      sender_message: "A gift.",
      recipient_notification_consent: "yes",
    }),
    "Notification consent must be a boolean.",
  );
  assertThrows(
    () => parseGiftDraftInputRaw({
      amount: "1000",
      sender_message: "A gift.",
      recipient_notification_consent: true,
      card_design: { theme: "elegant", palette: "champagne", elements: [], heart_placement: "balanced", heart_count: 0, rose_count: 0, rose_scale: 1 },
    }),
    "Notification consent requires a recipient contact.",
  );
});

Deno.test("consumer gift drafts cannot submit a custom envelope design", () => {
  assertThrows(() => parseGiftDraftInput({
    amount: "1000",
    envelope_design_id: "123e4567-e89b-42d3-a456-426614174000",
  }), "unsupported properties");
});


Deno.test("gift draft requires a non-empty personal message", () => {
  assertThrows(() => parseGiftDraftInput({ amount: "1000" }), "A missing personal message must be rejected.");
  assertThrows(() => parseGiftDraftInput({ amount: "1000", sender_message: "   " }), "A blank personal message must be rejected.");
  assertThrows(() => parseGiftDraftInputRaw({ amount: "1000", sender_message: "A gift.", recipient_whatsapp_phone: "+2348012345678", recipient_sms_phone: "+2348098765432" }), "A gift without a selected or custom card design must be rejected.");
});

Deno.test("gift draft requires both WhatsApp and SMS phone destinations", () => {
  assertThrows(() => parseGiftDraftInputRaw({ amount: "1000", sender_message: "A gift.", recipient_email: "recipient@example.com" }), "A gift draft without phone destinations must be rejected.");
  assertThrows(() => parseGiftDraftInputRaw({ amount: "1000", sender_message: "A gift.", recipient_whatsapp_phone: "+2348012345678" }), "A gift draft without an SMS destination must be rejected.");
  assertThrows(() => parseGiftDraftInputRaw({ amount: "1000", sender_message: "A gift.", recipient_sms_phone: "+2348098765432" }), "A gift draft without a WhatsApp destination must be rejected.");
});

Deno.test("gift draft retains only validated structured Card Studio design choices", () => {
  const input = parseGiftDraftInput({
    amount: "1000",
    sender_message: "A thoughtful gift for you.",
    card_design: {
      theme: "romantic",
      palette: "crimson",
      elements: ["rose", "heart", "ribbon"],
      heart_placement: "upper-right",
      heart_count: 4,
      rose_count: 3,
      rose_scale: 1.2,
    },
  });
  assert(input.cardDesign?.palette === "crimson", "Card palette was not retained.");
  assert(input.cardDesign?.heartCount === 4, "Heart quantity was not retained.");
  assert(input.cardDesign?.roseCount === 3, "Rose quantity was not retained.");
  assert(input.cardDesign?.elements.includes("ribbon"), "Approved decorative elements were not retained.");
});

Deno.test("gift draft rejects unsupported Card Studio design tokens and unsafe quantities", () => {
  assertThrows(() => parseGiftDraftInput({
    amount: "1000",
    card_design: {
      theme: "romantic",
      palette: "unlisted",
      elements: ["rose"],
      heart_placement: "center",
      heart_count: 2,
      rose_count: 2,
      rose_scale: 1,
    },
  }), "Unsupported card palette must be rejected.");
  assertThrows(() => parseGiftDraftInput({
    amount: "1000",
    card_design: {
      theme: "romantic",
      palette: "crimson",
      elements: ["rose"],
      heart_placement: "center",
      heart_count: 99,
      rose_count: 2,
      rose_scale: 1,
    },
  }), "Out-of-range decoration quantities must be rejected.");
});


Deno.test("digital gift design retains flower placement independently from hearts", () => {
  const parsed = parseGiftDraftInput({
    amount: "1000",
    sender_message: "A thoughtful gift for you.",
    card_design: {
      theme:"romantic", palette:"crimson", elements:["lily","heart"],
      heart_placement:"upper-right", flower_placement:"top",
      heart_count:2, rose_count:2, rose_scale:1,
    },
  });
  assert(parsed.cardDesign?.flowerPlacement === "top", "Flower placement was not retained.");
  assert(parsed.cardDesign.heartPlacement === "upper-right", "Heart placement was changed.");
});


Deno.test("gift draft accepts a published digital card catalogue identifier", () => {
  const designId = "123e4567-e89b-42d3-a456-426614174000";
  const parsed = parseGiftDraftInput({
    amount: "2500",
    sender_message: "A thoughtful gift.",
    design_id: designId,
  });
  assert(parsed.designId === designId, "Selected catalogue design ID was not retained.");
  assert(parsed.cardDesign === undefined, "A catalogue selection must not be converted into a custom Card Studio design.");
});

Deno.test("gift draft rejects mixing a catalogue design with a custom Card Studio design", () => {
  assertThrows(() => parseGiftDraftInput({
    amount: "2500",
    sender_message: "A thoughtful gift.",
    design_id: "123e4567-e89b-42d3-a456-426614174000",
    card_design: {
      theme: "birthday",
      palette: "champagne",
      elements: ["cake", "stars"],
      heart_placement: "balanced",
      heart_count: 0,
      rose_count: 0,
      rose_scale: 1,
    },
  }), "A gift draft must use one design source at a time.");
});


Deno.test("digital gift accepts a separate optional recipient-side dedication", () => {
  const result = parseGiftDraftInput({
    amount: "1000",
    sender_message: "Enjoy this gift.",
    card_dedication: "You make every day brighter.",
  });
  assert(result.cardDedication === "You make every day brighter.", "Digital card dedication was not retained.");
  assertThrows(() => parseGiftDraftInput({
    amount: "1000",
    sender_message: "Enjoy this gift.",
    card_dedication: "x".repeat(501),
  }), "exceeds");
});


Deno.test("digital sender message is capped to the physical and digital card layout", () => {
  assertThrows(() => parseGiftDraftInput({
    amount: "1000",
    sender_message: "x".repeat(801),
  }), "Sender message beyond the print-safe limit must be rejected.");
});
