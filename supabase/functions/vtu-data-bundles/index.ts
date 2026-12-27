import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { jsonResponse } from "../_shared/response.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { ValidationError } from "../_shared/validation.ts";
import { createVtpassAdapter, VTPASS_SANDBOX_BASE_URL } from "../_shared/vtu-providers/vtpass.ts";

const RATE_LIMIT: RateLimitPolicy = { name: "vtu-data-catalogue", limit: 30, windowSeconds: 300 };
function readEnv(name: string): string {
  try { return Deno.env.get(name)?.trim() ?? ""; } catch { return ""; }
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const network = new URL(request.url).searchParams.get("network")?.toLowerCase() ?? "";
  if (!["mtn","airtel","glo","9mobile"].includes(network)) {
    throw new ValidationError("Choose a supported mobile network.");
  }
  const environment = readEnv("VTPASS_ENVIRONMENT") || "sandbox";
  const expectedBase = environment === "live" ? "https://vtpass.com/api" : VTPASS_SANDBOX_BASE_URL;
  if (environment !== "sandbox" && environment !== "live") {
    throw new Error("VTpass environment configuration is invalid.");
  }
  const base = readEnv("VTPASS_BASE_URL");
  if (base && base !== expectedBase) throw new Error("VTpass base URL does not match the selected environment.");
  if (!readEnv("VTPASS_API_KEY") || !readEnv("VTPASS_PUBLIC_KEY")) {
    throw new Error("VTpass credentials for the selected environment have not been configured.");
  }

  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: RATE_LIMIT,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const plans = await createVtpassAdapter().getDataBundles(network);
  return jsonResponse({
    success: true,
    message: "Available data bundles retrieved.",
    data: { network, bundles: plans.map((plan) => ({
      code: plan.code, name: plan.name,
      amount_minor: String(Math.round(plan.amountNaira * 100)),
      currency: "NGN",
    })) },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "vtu-data-bundles", allowedMethods: ["GET"] });

Deno.serve(handler);
