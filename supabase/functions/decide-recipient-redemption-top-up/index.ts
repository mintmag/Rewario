/**
 * Records an explicit recipient decision on a shortfall quote.
 * Approval is consent only: checkout, payment and reservation remain disabled.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { sha256Hex } from "../_shared/security.ts";
import { parseJsonRequest, ValidationError } from "../_shared/validation.ts";
import { conflictResponse, errorResponse, notFoundResponse, successResponse } from "../_shared/response.ts";

const POLICY: RateLimitPolicy = { name: "recipient-top-up-decision", limit: 12, windowSeconds: 900 };

const handler = createEdgeHandler(async (request, context) => {
  const body = await parseJsonRequest(request, 2048) as Record<string, unknown>;
  const allowed = new Set(["quote_id", "access_token", "decision"]);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ValidationError("The decision request contains unsupported fields.");
  }
  const quoteId = typeof body.quote_id === "string" ? body.quote_id.trim() : "";
  const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
  const decision = typeof body.decision === "string" ? body.decision.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(quoteId) ||
      !/^[A-Za-z0-9_-]{40,64}$/.test(accessToken) ||
      !["preview", "approve", "decline"].includes(decision)) {
    throw new ValidationError("Provide a valid quote, active redemption session and recipient decision.");
  }

  const service = createSupabaseServiceRoleClient();
  const user = await requireAuthenticatedUser(request, service);
  if (!user.email || !user.email_confirmed_at) {
    return errorResponse("Verify your Rewario account email before requesting or approving an additional payment.", {
      status: 403,
      code: "RECIPIENT_EMAIL_VERIFICATION_REQUIRED",
      requestId: context.requestId,
    });
  }
  const limiter = createSupabaseRateLimitStore(service);
  await requireRateLimit({
    policy: POLICY,
    identifier: getRequestIpIdentifier(request) + ":user:" + user.id,
    store: limiter,
  });
  const accessTokenHash = await sha256Hex(accessToken);

  const callDecision = async (
    action: "preview" | "approve" | "decline",
    terms: Record<string, unknown> | null = null,
    digest: string | null = null,
  ) => await service.rpc("decide_recipient_redemption_top_up_quote", {
    p_quote_id: quoteId,
    p_recipient_user_id: user.id,
    p_access_token_hash: accessTokenHash,
    p_decision: action,
    p_approval_terms_snapshot: terms,
    p_approval_terms_sha256: digest,
  });

  if (decision === "preview") {
    const preview = await callDecision("preview");
    if (preview.error || !preview.data) {
      return notFoundResponse("The quote or recipient redemption session is unavailable.", { requestId: context.requestId });
    }
    const terms = (preview.data as Record<string, unknown>).terms as Record<string, unknown>;
    const digest = await sha256Hex(JSON.stringify(terms));
    return successResponse({
      ...preview.data,
      approval_terms_sha256: digest,
      message: "Review the exact amounts and item details. Previewing is not approval, payment or a reservation.",
    }, "Recipient approval terms loaded.", { requestId: context.requestId });
  }

  if (decision === "decline") {
    const declined = await callDecision("decline");
    if (declined.error || !declined.data) {
      return conflictResponse("This quote can no longer be declined. Refresh the gift and review its current status.", { requestId: context.requestId });
    }
    return successResponse({
      ...declined.data,
      message: "You declined the additional payment. No payment was taken and no redemption was reserved.",
    }, "Recipient decision recorded.", { requestId: context.requestId });
  }

  const preview = await callDecision("preview");
  if (preview.error || !preview.data) {
    return notFoundResponse("The quote or recipient redemption session is unavailable.", { requestId: context.requestId });
  }
  const terms = (preview.data as Record<string, unknown>).terms as Record<string, unknown>;
  const digest = await sha256Hex(JSON.stringify(terms));
  const approved = await callDecision("approve", terms, digest);
  if (approved.error || !approved.data) {
    return conflictResponse("The quote changed or expired before approval could be recorded. Review the latest gift value and try again.", { requestId: context.requestId });
  }
  return successResponse({
    ...approved.data,
    message: "Your approval has been recorded for these exact terms. No payment has been taken, no redemption has been reserved, and secure checkout is not enabled yet.",
  }, "Recipient approval recorded.", { requestId: context.requestId });
}, { functionName: "decide-recipient-redemption-top-up", allowedMethods: ["POST"] });

Deno.serve(handler);
