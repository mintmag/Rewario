/**
 * Rewario Customer Support Intelligence — bounded, deterministic assistance.
 * It only transforms content from an already-authorised case. It never writes
 * to support records, sends replies, changes priority or assigns a team.
 */
export interface SupportIntelligenceTicket {
  ticket_reference?: string;
  ticket_category?: string;
  subject?: string;
  priority?: string;
  ticket_status?: string;
}
export interface SupportIntelligenceMessage {
  sender_type?: string;
  message_type?: string;
  message_body?: string;
  is_internal_note?: boolean;
}
const SECRET_PATTERNS = [
  /\b(?:password|passcode|one[- ]time password|otp|cvv|cvc|security code|gift reveal pin|redemption secret)\s*[:=]\s*[^\s,;]+/gi,
  /\b(?:card number|credit card|debit card)\s*[:=]\s*(?:\d[ -]?){13,19}/gi,
];
export function redactSupportSecrets(value: string): string {
  let result = value;
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, "[sensitive detail removed]");
  return result.slice(0, 1200);
}
function clean(value: unknown, max = 500): string {
  return typeof value === "string" ? redactSupportSecrets(value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()).slice(0, max) : "";
}
const CATEGORY_SIGNALS: Array<[string, RegExp]> = [
  ["payments", /payment|charged|debit|transfer|funding|transaction|refund/i],
  ["account", /sign.?in|login|password|account|verification|otp|profile/i],
  ["digital_gifts", /digital gift|gift card|gift balance|reveal|redemption/i],
  ["physical_surprises", /surprise|physical card|delivery|dispatch|courier/i],
  ["airtime_data", /airtime|data bundle|mobile data|recharge/i],
  ["bill_payments", /electricity|utility bill|tv subscription|bill payment/i],
  ["marketplace", /marketplace|product|merchant|listing|catalogue|catalog/i],
  ["technical", /error|bug|page|website|app|loading|crash|technical/i],
];
export function buildSupportIntelligence(
  ticket: SupportIntelligenceTicket,
  messages: SupportIntelligenceMessage[],
) {
  const publicMessages = messages
    .filter((message) => message.is_internal_note !== true)
    .map((message) => ({
      sender: clean(message.sender_type, 40) || "participant",
      body: clean(message.message_body, 1200),
    }))
    .filter((message) => message.body)
    .slice(-5);
  const subject = clean(ticket.subject, 120);
  const category = clean(ticket.ticket_category, 60) || "other";
  const searchable = [subject, ...publicMessages.map((message) => message.body)].join(" ");
  const matchedCategory = CATEGORY_SIGNALS.find(([, pattern]) => pattern.test(searchable))?.[0];
  const recommendedCategory = category === "other" && matchedCategory ? matchedCategory : category;
  const riskSignal = /account takeover|unauthori[sz]ed access|did not authori[sz]e (?:this )?(?:login|access)|fraud|stolen card|security breach|someone else accessed/i.test(searchable);
  const currentPriority = clean(ticket.priority, 30) || "normal";
  const recommendedPriority = riskSignal && !["urgent", "critical"].includes(currentPriority)
    ? "urgent"
    : currentPriority;
  const summaryLines = [
    subject ? "Subject: " + subject : "Subject: Not provided",
    "Current category: " + category.replaceAll("_", " "),
    "Current status: " + (clean(ticket.ticket_status, 40) || "unknown").replaceAll("_", " "),
    ...publicMessages.slice(-3).map((message) => message.sender + ": " + message.body.slice(0, 260)),
  ];
  const summary = summaryLines.join("\n").slice(0, 1600);
  const replyDraft = [
    "Thank you for contacting Rewario.",
    subject ? "We understand you need assistance with: " + subject + "." : "We have received your support request.",
    "Our support team is reviewing the information in this case. If we need any additional details, we will ask here through your support case.",
    "For your security, please do not share passwords, one-time codes, card security codes, gift reveal PINs or redemption secrets.",
  ].join("\n\n");
  return {
    summary,
    routing: {
      recommendedCategory,
      recommendedPriority,
      riskSignal,
      reason: matchedCategory && category === "other"
        ? "The case wording contains signals associated with this category."
        : riskSignal
        ? "The case wording contains a possible account-security or fraud signal; staff review is recommended."
        : "The current category and priority are retained unless an authorised staff member chooses to change them.",
      requiresStaffReview: true,
    },
    replyDraft,
    replyDraftOnly: true,
    internalNotesIncluded: false,
    writesPerformed: false,
  };
}
