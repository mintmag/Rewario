/**
 * Rewario Intelligence Core — task registry and safety boundary.
 *
 * This module does not call an LLM, access customer data, or execute actions.
 * It gives future domain agents one shared, testable policy registry. Every
 * data read or mutation must still go through the existing authenticated
 * service/API that owns that domain.
 */

export type IntelligenceActor =
  | "customer"
  | "support_staff"
  | "merchant"
  | "supplier"
  | "admin";

export type IntelligenceAutonomy =
  | "read_only"
  | "advisory"
  | "draft_only"
  | "recommendation_only"
  | "approval_required";

export type IntelligenceDomain =
  | "gifting"
  | "creative"
  | "customer_service"
  | "value_services"
  | "merchant_operations"
  | "supplier_operations"
  | "administration"
  | "security";

export interface IntelligenceTaskPolicy {
  key: string;
  domain: IntelligenceDomain;
  actors: readonly IntelligenceActor[];
  autonomy: IntelligenceAutonomy;
  dataAccess: "none" | "own_records" | "assigned_cases" | "permission_scoped_aggregate";
  execution: "no_execution" | "existing_authorized_api_only";
  description: string;
}

const policy = (
  key: string,
  domain: IntelligenceDomain,
  actors: IntelligenceActor[],
  autonomy: IntelligenceAutonomy,
  dataAccess: IntelligenceTaskPolicy["dataAccess"],
  execution: IntelligenceTaskPolicy["execution"],
  description: string,
): IntelligenceTaskPolicy => Object.freeze({
  key, domain, actors: Object.freeze(actors), autonomy, dataAccess, execution, description,
});

/**
 * Start with bounded assistance tasks that map to existing Rewario domains.
 * This registry deliberately contains no money movement, balance changes,
 * permission changes, provider configuration, order approval or fulfilment
 * execution task.
 */
export const REWARIO_INTELLIGENCE_TASKS: readonly IntelligenceTaskPolicy[] = Object.freeze([
  policy("gift_guidance", "gifting", ["customer"], "advisory", "none", "no_execution",
    "Explain the Digital Gift model and guide the sender through eligible choices."),
  policy("surprise_guidance", "gifting", ["customer"], "advisory", "none", "no_execution",
    "Guide a customer through Rewario Surprises as a separate physical delivery service."),
  policy("gift_status_explanation", "gifting", ["customer"], "read_only", "own_records", "existing_authorized_api_only",
    "Explain gift status using the authenticated customer's own gift records."),
  policy("message_draft", "creative", ["customer"], "draft_only", "none", "no_execution",
    "Prepare editable gift-message wording from sender-supplied details."),
  policy("card_design_brief", "creative", ["customer"], "draft_only", "none", "no_execution",
    "Translate a bounded design brief into supported Card Studio instructions."),
  policy("service_status_explanation", "value_services", ["customer"], "read_only", "own_records", "existing_authorized_api_only",
    "Explain an authenticated customer's own airtime, data or bill-service status."),
  policy("support_case_guidance", "customer_service", ["customer"], "advisory", "own_records", "existing_authorized_api_only",
    "Help a customer prepare a support case without exposing private staff notes."),
  policy("support_case_summary", "customer_service", ["support_staff"], "read_only", "assigned_cases", "existing_authorized_api_only",
    "Summarise a case only after the support API confirms assignment and scope."),
  policy("support_reply_draft", "customer_service", ["support_staff"], "draft_only", "assigned_cases", "no_execution",
    "Draft a customer-facing reply for staff review; never send it autonomously."),
  policy("support_routing_recommendation", "customer_service", ["support_staff", "admin"], "recommendation_only", "assigned_cases", "no_execution",
    "Recommend a support category, priority or team for an authorised staff member to review."),
  policy("merchant_submission_guidance", "merchant_operations", ["merchant"], "advisory", "own_records", "existing_authorized_api_only",
    "Explain merchant onboarding, evidence and listing requirements from approved policy."),
  policy("merchant_listing_feedback", "merchant_operations", ["merchant", "admin"], "recommendation_only", "own_records", "existing_authorized_api_only",
    "Explain listing validation findings; approval remains with the authorised workflow."),
  policy("supplier_submission_guidance", "supplier_operations", ["supplier"], "advisory", "own_records", "existing_authorized_api_only",
    "Explain supplier onboarding, verification and agreement requirements."),
  policy("supplier_procurement_status", "supplier_operations", ["supplier"], "read_only", "own_records", "existing_authorized_api_only",
    "Explain only the supplier's authorised procurement and order status."),

  policy("email_intake_classification", "customer_service", ["support_staff", "admin"], "recommendation_only", "assigned_cases", "no_execution",
    "Classify an inbound email after the authorised mailbox and case scope have been verified."),
  policy("email_thread_summary", "customer_service", ["support_staff", "admin"], "read_only", "assigned_cases", "existing_authorized_api_only",
    "Summarise an authorised email thread while excluding private notes and unrelated mailbox content."),
  policy("email_reply_draft", "customer_service", ["support_staff", "admin"], "draft_only", "assigned_cases", "no_execution",
    "Prepare an editable email reply for staff review; never send it autonomously."),
  policy("email_send_approved", "customer_service", ["support_staff", "admin"], "approval_required", "assigned_cases", "existing_authorized_api_only",
    "Send only the exact message explicitly approved by an authorised operator through the connected email provider."),
  policy("whatsapp_intake_classification", "customer_service", ["support_staff", "admin"], "recommendation_only", "assigned_cases", "no_execution",
    "Classify an inbound WhatsApp conversation only after verified sender and case scope checks."),
  policy("whatsapp_reply_draft", "customer_service", ["support_staff", "admin"], "draft_only", "assigned_cases", "no_execution",
    "Prepare an editable WhatsApp response for staff review; do not send free-form messages autonomously."),
  policy("whatsapp_send_approved_template", "customer_service", ["support_staff", "admin"], "approval_required", "assigned_cases", "existing_authorized_api_only",
    "Send an approved WhatsApp template only after explicit operator approval, valid consent and provider-policy checks."),
  policy("operations_summary", "administration", ["admin"], "read_only", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Summarise operational metrics within the administrator's verified geographic and permission scope."),
  policy("support_sla_review", "administration", ["admin"], "recommendation_only", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Identify support backlog and SLA risks and recommend follow-up; do not alter cases."),
  policy("merchant_governance_review", "merchant_operations", ["admin"], "recommendation_only", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Summarise merchant onboarding and listing exceptions for an authorised reviewer."),
  policy("supplier_governance_review", "supplier_operations", ["admin"], "recommendation_only", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Summarise supplier verification and procurement exceptions for an authorised reviewer."),
  policy("security_event_triage", "security", ["admin"], "recommendation_only", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Prioritise security events for investigation; never close or suppress an alert automatically."),
  policy("workflow_recommendation", "administration", ["admin"], "approval_required", "permission_scoped_aggregate", "existing_authorized_api_only",
    "Prepare a proposed routine workflow change for explicit authorised review and confirmation."),
]);

/**
 * Resolve the Concierge's customer-facing actor from Supabase Auth's
 * server-verified app_metadata. An absent role is the normal customer
 * account default; any explicitly assigned non-customer role is denied.
 * Never use user_metadata or request-body role claims for this decision.
 */
export function isCustomerIntelligenceActor(appMetadata: unknown): boolean {
  if (!appMetadata || typeof appMetadata !== "object" || Array.isArray(appMetadata)) return true;
  const role = (appMetadata as Record<string, unknown>).role;
  if (role === undefined || role === null || role === "") return true;
  return typeof role === "string" && role.trim().toLowerCase() === "customer";
}

export class IntelligencePolicyError extends Error {
  readonly code = "INTELLIGENCE_TASK_NOT_ALLOWED";

  constructor(message = "This Rewario Intelligence task is not available to this role.") {
    super(message);
    this.name = "IntelligencePolicyError";
  }
}

export function getIntelligenceTaskPolicy(taskKey: string): IntelligenceTaskPolicy | null {
  if (typeof taskKey !== "string") return null;
  return REWARIO_INTELLIGENCE_TASKS.find((item) => item.key === taskKey) ?? null;
}

/**
 * Resolve a task only after the caller has derived actorType from a verified
 * server-side session and, where relevant, checked the actor's live role,
 * permissions and geographic scope. Never pass browser-supplied role claims.
 */
export function authorizeIntelligenceTask(input: {
  taskKey: string;
  actorType: IntelligenceActor;
  authorizationVerified: boolean;
  scopeVerified: boolean;
}): IntelligenceTaskPolicy {
  if (input.authorizationVerified !== true || input.scopeVerified !== true) {
    throw new IntelligencePolicyError("Verify the actor's identity, permissions and scope before routing this task.");
  }
  const task = getIntelligenceTaskPolicy(input.taskKey);
  if (!task || !task.actors.includes(input.actorType)) {
    throw new IntelligencePolicyError();
  }
  return task;
}
