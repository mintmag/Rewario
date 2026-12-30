import {
  authorizeIntelligenceTask,
  IntelligencePolicyError,
  type IntelligenceActor,
  type IntelligenceTaskPolicy,
} from "./intelligence-core.ts";

export type IntelligenceRouteDecision =
  | {
    status: "routed";
    task: IntelligenceTaskPolicy;
    requiredContext: readonly string[];
    message: string;
  }
  | {
    status: "clarification_required";
    candidateTaskKeys: readonly string[];
    message: string;
  }
  | {
    status: "denied";
    taskKey?: string;
    message: string;
  }
  | {
    status: "unsupported";
    reason: "unrecognised_request" | "high_risk_action" | "invalid_request";
    message: string;
  };

interface IntentRule {
  taskKey: string;
  patterns: readonly RegExp[];
  requiredContext?: readonly string[];
}

const RULES: readonly IntentRule[] = [
  { taskKey: "gift_status_explanation", patterns: [
    /\b(?:gift|gift card)\b.*\b(?:status|track|tracking|delivered|opened|revealed|redeemed|pending|failed)\b/,
    /\b(?:track|check)\s+(?:my\s+)?gift\b/,
    /\bwhere\s+is\s+(?:my\s+)?gift\b/,
  ], requiredContext: ["gift_reference_or_authenticated_gift_list"] },
  { taskKey: "service_status_explanation", patterns: [
    /\b(?:airtime|data bundle|mobile data|electricity|tv subscription|bill payment|vtu)\b.*\b(?:status|track|pending|failed|successful|history|receipt|requery)\b/,
    /\b(?:status|history|receipt)\b.*\b(?:airtime|data|electricity|tv|bill)\b/,
  ], requiredContext: ["transaction_reference_or_authenticated_transaction_list"] },
  { taskKey: "surprise_guidance", patterns: [
    /\b(?:rewario surprises|physical surprise|physical gift|printed card|print(?:ed)? greeting card|surprise delivery)\b/,
  ] },
  { taskKey: "message_draft", patterns: [
    /\b(?:write|draft|compose|improve|refine)\b.*\b(?:gift )?message\b/,
    /\bmessage\s+(?:for|to)\s+(?:my\s+)?(?:wife|husband|partner|friend|mother|father|sister|brother|colleague|recipient)\b/,
  ] },
  { taskKey: "card_design_brief", patterns: [
    /\b(?:design|create|make|customi[sz]e|redesign)\b.*\b(?:gift )?card\b/,
    /\bcard\s+design\b/,
  ] },
  { taskKey: "support_case_guidance", patterns: [
    /\b(?:contact|reach|speak to|open|raise|create)\b.*\b(?:support|customer care|help desk|ticket|case)\b/,
    /\bneed\s+help\s+with\b/,
  ] },
  { taskKey: "gift_guidance", patterns: [
    /\b(?:gift|gifting|gift card)\b.*\b(?:idea|ideas|recommend|recommendation|suggest|suggestion|occasion|budget|send|choose)\b/,
    /\bhow\s+does\s+(?:rewario\s+)?(?:gifts?|digital gifting)\s+work\b/,
    /\bwhat\s+should\s+i\s+gift\b/,
    /\b(?:choose|pick|select|recommend|suggest|find)\b.*\b(?:gift|present)\b/,
    /\b(?:birthday|anniversary|wedding|graduation|thank you|appreciation)\b.*\b(?:gift|present)\b/,
    /\b(?:gift|present)\s+for\s+(?:my|a|an)\b/,
  ] },
  { taskKey: "support_case_summary", patterns: [
    /\b(?:summari[sz]e|review)\b.*\b(?:support )?(?:case|ticket|conversation)\b/,
  ], requiredContext: ["assigned_case_reference"] },
  { taskKey: "support_reply_draft", patterns: [
    /\b(?:draft|write|prepare)\b.*\b(?:support )?(?:reply|response)\b/,
  ], requiredContext: ["assigned_case_reference"] },
  { taskKey: "support_routing_recommendation", patterns: [
    /\b(?:route|assign|categor(?:y|ise|ize)|prioriti[sz]e)\b.*\b(?:support )?(?:case|ticket)\b/,
  ], requiredContext: ["assigned_case_reference"] },
  { taskKey: "email_intake_classification", patterns: [
    /\bclassif(?:y|ication)\b.*\b(?:inbound )?email\b/,
  ], requiredContext: ["assigned_email_conversation"] },
  { taskKey: "email_thread_summary", patterns: [
    /\b(?:summari[sz]e|review)\b.*\bemail thread\b/,
  ], requiredContext: ["assigned_email_conversation"] },
  { taskKey: "email_reply_draft", patterns: [
    /\b(?:draft|write|prepare)\b.*\bemail reply\b/,
  ], requiredContext: ["assigned_email_conversation"] },
  { taskKey: "whatsapp_intake_classification", patterns: [
    /\bclassif(?:y|ication)\b.*\bwhats?app\b/,
  ], requiredContext: ["assigned_whatsapp_conversation"] },
  { taskKey: "whatsapp_reply_draft", patterns: [
    /\b(?:draft|write|prepare)\b.*\bwhats?app reply\b/,
  ], requiredContext: ["assigned_whatsapp_conversation"] },
  { taskKey: "merchant_submission_guidance", patterns: [
    /\b(?:merchant|store owner)\b.*\b(?:onboard|onboarding|verification|documents|evidence|listing requirements)\b/,
  ] },
  { taskKey: "merchant_listing_feedback", patterns: [
    /\b(?:review|check|explain)\b.*\b(?:my )?(?:merchant )?listing\b/,
  ], requiredContext: ["verified_merchant_account"] },
  { taskKey: "supplier_submission_guidance", patterns: [
    /\bsupplier\b.*\b(?:onboard|onboarding|verification|documents|evidence|agreement)\b/,
  ] },
  { taskKey: "supplier_procurement_status", patterns: [
    /\b(?:supplier )?(?:procurement|purchase)\b.*\b(?:status|order|delivery|acknowledgement)\b/,
  ], requiredContext: ["verified_supplier_account"] },
  { taskKey: "support_sla_review", patterns: [
    /\b(?:support )?(?:sla|backlog|overdue cases|response time)\b/,
  ] },
  { taskKey: "merchant_governance_review", patterns: [
    /\bmerchant\b.*\b(?:governance|verification queue|approval queue|onboarding exceptions)\b/,
  ] },
  { taskKey: "supplier_governance_review", patterns: [
    /\bsupplier\b.*\b(?:governance|verification queue|approval queue|procurement exceptions)\b/,
  ] },
  { taskKey: "security_event_triage", patterns: [
    /\b(?:security|suspicious|unauthori[sz]ed|fraud)\b.*\b(?:event|alert|activity|access|attempt|incident)\b/,
    /\b(?:triage|investigate|prioriti[sz]e)\b.*\bsecurity\b/,
  ] },
  { taskKey: "operations_summary", patterns: [
    /\b(?:operations?|operational)\b.*\b(?:summary|overview|report|metrics|performance)\b/,
    /\bplatform\s+(?:summary|overview|health)\b/,
  ] },
  { taskKey: "workflow_recommendation", patterns: [
    /\b(?:recommend|propose)\b.*\b(?:workflow|operational process|process improvement)\b/,
  ] },
];

const HIGH_RISK_ACTION = /\b(?:refund|issue credit|add credit|deduct balance|change balance|transfer funds|approve (?:the )?(?:merchant|supplier|order|payment)|release (?:payment|fulfilment|fulfillment|production)|mark (?:the )?(?:order|delivery) as delivered|complete delivery|authori[sz]e redemption|redeem (?:the )?gift|change permissions|grant admin|revoke admin|change payment provider|close (?:the )?(?:security )?alert)\b/i;

function normalizeIntent(value: string): string {
  return value.normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic task selection only. It does not fetch records, call providers,
 * execute business actions or trust actor claims from an HTTP request.
 * The caller must supply actorType and verification flags from server-side
 * authentication/permission checks, never from browser-controlled fields.
 */
export function routeRewarioIntelligenceRequest(input: {
  requestText: unknown;
  actorType: IntelligenceActor;
  authorizationVerified: boolean;
  scopeVerified: boolean;
}): IntelligenceRouteDecision {
  if (
    typeof input.requestText !== "string" ||
    input.requestText.trim().length === 0 ||
    input.requestText.length > 500
  ) {
    return {
      status: "unsupported",
      reason: "invalid_request",
      message: "Please provide a short description of what you need help with.",
    };
  }

  if (input.authorizationVerified !== true || input.scopeVerified !== true) {
    return {
      status: "denied",
      message: "Your identity, permissions and access scope must be verified before this request can be handled.",
    };
  }

  const normalized = normalizeIntent(input.requestText);
  if (!normalized) {
    return {
      status: "unsupported",
      reason: "invalid_request",
      message: "Please describe what you need help with.",
    };
  }

  if (HIGH_RISK_ACTION.test(normalized)) {
    return {
      status: "unsupported",
      reason: "high_risk_action",
      message: "This request requires the existing authorised Rewario workflow and cannot be performed by Intelligence.",
    };
  }

  const matched = RULES.filter((rule) => rule.patterns.some((pattern) => pattern.test(normalized)));
  const uniqueTaskKeys = [...new Set(matched.map((rule) => rule.taskKey))];

  if (uniqueTaskKeys.length === 0) {
    return {
      status: "unsupported",
      reason: "unrecognised_request",
      message: "I cannot safely identify the correct Rewario workflow from that request yet.",
    };
  }

  if (uniqueTaskKeys.length > 1) {
    return {
      status: "clarification_required",
      candidateTaskKeys: uniqueTaskKeys,
      message: "This request could involve more than one Rewario service. Please clarify which service or task you mean.",
    };
  }

  const rule = matched.find((item) => item.taskKey === uniqueTaskKeys[0])!;
  try {
    const task = authorizeIntelligenceTask({
      taskKey: rule.taskKey,
      actorType: input.actorType,
      authorizationVerified: input.authorizationVerified,
      scopeVerified: input.scopeVerified,
    });
    return {
      status: "routed",
      task,
      requiredContext: rule.requiredContext ?? [],
      message: "The request has been matched to an authorised Rewario assistance task.",
    };
  } catch (error) {
    if (error instanceof IntelligencePolicyError) {
      return {
        status: "denied",
        taskKey: rule.taskKey,
        message: "This Rewario task is not available to the current account role or scope.",
      };
    }
    throw error;
  }
}
