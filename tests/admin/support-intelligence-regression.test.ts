function includes(source: string, expected: string, label: string) {
  if (!source.includes(expected)) throw new Error(label + ": missing " + expected);
}
Deno.test("staff Support Intelligence is permission-scoped, assigned-case-only and non-executing", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/support-intelligence/index.ts", import.meta.url));
  const helper = await Deno.readTextFile(new URL("../../supabase/functions/_shared/support-intelligence.ts", import.meta.url));
  const ui = await Deno.readTextFile(new URL("../../admin/support/support.js", import.meta.url));
  includes(endpoint, "requireAuthenticatedUser", "verified staff identity");
  includes(endpoint, "view_support_tickets", "support view permission");
  includes(endpoint, "manage_support_tickets", "support management permission");
  includes(endpoint, 'eq("assignment_status", "active")', "active case assignment");
  includes(endpoint, 'eq("is_internal_note", false)', "customer-visible conversation only");
  includes(endpoint, '"support_case_summary"', "case summary task policy");
  includes(endpoint, '"support_reply_draft"', "reply draft task policy");
  includes(endpoint, '"support_routing_recommendation"', "routing recommendation task policy");
  includes(helper, "writesPerformed: false", "no case mutation");
  includes(helper, "replyDraftOnly: true", "draft-only response");
  includes(helper, "internalNotesIncluded: false", "private notes excluded");
  includes(ui, "/functions/v1/support-intelligence", "staff workspace integration");
  includes(ui, "Editable suggested customer reply", "editable draft UI");
  includes(ui, "Nothing is sent or changed automatically.", "non-executing UI explanation");
  if (ui.includes("innerHTML") || endpoint.includes("reply_to_support_ticket_atomic") ||
      endpoint.includes("admin_support_ticket_action_atomic")) {
    throw new Error("Support Intelligence must not inject HTML or execute support actions.");
  }
});
