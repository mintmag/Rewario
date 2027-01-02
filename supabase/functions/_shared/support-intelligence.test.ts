import { buildSupportIntelligence, redactSupportSecrets } from "./support-intelligence.ts";
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
Deno.test("support intelligence summarises only customer-visible case messages", () => {
  const result = buildSupportIntelligence(
    { ticket_reference: "RW-100", ticket_category: "other", subject: "Payment charged twice", priority: "normal", ticket_status: "open" },
    [
      { sender_type: "customer", message_body: "I was charged twice for one payment." },
      { sender_type: "staff", message_body: "INTERNAL: escalate to finance", is_internal_note: true },
      { sender_type: "customer", message_body: "The second debit is still showing." },
    ],
  );
  assert(result.summary.includes("charged twice"), "The public case summary should include the reported issue.");
  assert(!result.summary.includes("INTERNAL"), "Private staff notes must never enter the generated summary.");
  assert(result.internalNotesIncluded === false, "The response must declare that internal notes were excluded.");
});
Deno.test("support routing suggestions remain recommendations and do not mutate ticket values", () => {
  const result = buildSupportIntelligence(
    { ticket_category: "other", subject: "Someone accessed my account without permission", priority: "normal", ticket_status: "open" },
    [{ sender_type: "customer", message_body: "I did not authorise this login and I did not make the access request." }],
  );
  assert(result.routing.recommendedCategory === "account", "Account access concerns should be suggested as account cases.");
  assert(result.routing.recommendedPriority === "urgent", "Possible account compromise should be flagged for urgent staff review.");
  assert(result.routing.requiresStaffReview === true, "Routing suggestions must require staff review.");
  assert(result.writesPerformed === false, "Intelligence must not mutate the case.");
});
Deno.test("support reply assistance creates a draft but never sends it", () => {
  const result = buildSupportIntelligence(
    { subject: "A delivery enquiry", ticket_status: "open" },
    [{ sender_type: "customer", message_body: "Where is my delivery?" }],
  );
  assert(result.replyDraft.startsWith("Thank you for contacting Rewario."), "A courteous draft should be prepared.");
  assert(result.replyDraftOnly === true && result.writesPerformed === false, "The draft must remain unsent.");
  assert(result.replyDraft.includes("do not share passwords"), "Security guidance should be included.");
});
Deno.test("support intelligence redacts sensitive credentials before drafting", () => {
  const redacted = redactSupportSecrets("My OTP: 123456 and password: secret123");
  assert(!redacted.includes("123456") && !redacted.includes("secret123"), "Sensitive credentials must be removed.");
});
