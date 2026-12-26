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
    recipient_country_code: "NG",
    recipient_state: "Lagos",
    recipient_city: "Ikeja",
    recipient_location_acknowledged: false,
    recipient_email: "recipient@example.com",
    recipient_whatsapp_phone: "+2348012345678",
    recipient_sms_phone: "+2348098765432",
    design_id: "123e4567-e89b-42d3-a456-426614174000",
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

Deno.test("gift draft separates free-choice and restricted redemption modes", () => {
  const freeChoice = parseGiftDraftInput({ amount: "2500", sender_message: "Enjoy choosing." });
  assert(freeChoice.giftChoiceMode === "free_choice", "Free choice must remain the default.");
  const restricted = parseGiftDraftInput({
    amount: "2500",
    sender_message: "A selected experience for you.",
    gift_choice_mode: "restricted",
    restricted_redemption_type: "merchant_product",
    restricted_redemption_id: "123e4567-e89b-42d3-a456-426614174001",
  });
  assert(restricted.giftChoiceMode === "restricted", "Restricted gift mode was not retained.");
  assert(restricted.restrictedRedemptionType === "merchant_product", "Restricted redemption type was not retained.");
  assert(restricted.restrictedRedemptionId === "123e4567-e89b-42d3-a456-426614174001", "Restricted selection ID was not retained.");
  assertThrows(() => parseGiftDraftInput({
    amount: "2500", sender_message: "Invalid selection.",
    gift_choice_mode: "restricted", restricted_redemption_type: "merchant_product",
  }), "Restricted gifts must require a valid selected item.");
  assertThrows(() => parseGiftDraftInput({
    amount: "2500", sender_message: "Invalid free choice.",
    restricted_redemption_type: "merchant_product",
    restricted_redemption_id: "123e4567-e89b-42d3-a456-426614174001",
  }), "Free-choice gifts must not carry restricted selections.");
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


Deno.test("gift draft rejects a missing or blank personal message", () => {
  assertThrows(
    () => parseGiftDraftInput({ amount: "1000", sender_message: "" }),
    "A missing personal message must be rejected.",
  );
  assertThrows(
    () => parseGiftDraftInput({ amount: "1000", sender_message: "   " }),
    "A whitespace-only personal message must be rejected.",
  );
});

Deno.test("gift draft requires both recipient phone and WhatsApp destinations", () => {
  assertThrows(
    () => parseGiftDraftInput({ amount: "1000", sender_message: "Hello.", recipient_whatsapp_phone: undefined }),
    "A missing WhatsApp number must be rejected.",
  );
  assertThrows(
    () => parseGiftDraftInput({ amount: "1000", sender_message: "Hello.", recipient_sms_phone: undefined }),
    "A missing phone number must be rejected.",
  );
});


Deno.test("gift draft requires a recipient state but treats city as optional metadata", () => {
  assertThrows(() => parseGiftDraftInput({amount:"1000",sender_message:"Hello.",recipient_state:""}), "Recipient state is required.");
  const stateOnly = parseGiftDraftInput({amount:"1000",sender_message:"Hello.",recipient_state:"Lagos",recipient_city:undefined});
  assert(stateOnly.recipientCountryCode === "NG" && stateOnly.recipientState === "Lagos", "Recipient state should be retained.");
  assert(stateOnly.recipientCity === undefined, "A city must not be required to create a statewide digital gift.");
  const withCity = parseGiftDraftInput({amount:"1000",sender_message:"Hello.",recipient_state:"Lagos",recipient_city:"Ikeja"});
  assert(withCity.recipientCity === "Ikeja", "Optional city metadata should be retained when supplied.");
});


Deno.test("gift draft records explicit acknowledgement when local merchant coverage is absent", () => {
  const gift = parseGiftDraftInput({amount:"1000",sender_message:"Hello.",recipient_state:"Lagos",recipient_city:"Ikeja",recipient_location_acknowledged:true});
  assert(gift.recipientLocationAcknowledged === true, "Sender acknowledgement must be retained.");
  assertThrows(() => parseGiftDraftInput({amount:"1000",sender_message:"Hello.",recipient_state:"Lagos",recipient_city:"Ikeja",recipient_location_acknowledged:"yes"}), "confirmed explicitly");
});
