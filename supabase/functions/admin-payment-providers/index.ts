import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { requirePermission } from "../_shared/permissions.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getRequestIpIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, conflictResponse, forbiddenResponse, notFoundResponse, successResponse } from "../_shared/response.ts";
import { isPaymentAdapterRegistered } from "../_shared/payment-adapter-registry.ts";

const POLICY: RateLimitPolicy = { name: "admin-payment-providers", limit: 30, windowSeconds: 900 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requirePermission(user.id, "manage_payment_integrations", service, { scopeType: "global", scopeId: "*" });
  await requireRateLimit({
    policy: POLICY,
    identifier: user.id + ":" + getRequestIpIdentifier(request),
    store: createSupabaseRateLimitStore(service),
  });

  if (request.method === "GET") {
    const [providers, configs, countries] = await Promise.all([
      service.from("payment_providers")
        .select("id,provider_code,provider_name,provider_description,supports_collections,supports_payouts,supports_refunds,supports_webhooks,supports_payment_verification,is_active,maintenance_mode")
        .order("provider_name", { ascending: true }).limit(100),
      service.from("payment_provider_configs")
        .select("id,country_id,provider_id,currency_code,payment_method,priority,is_primary,is_enabled,maintenance_mode,minimum_amount_minor,maximum_amount_minor,public_config,credential_secret_name,updated_at")
        .order("country_id", { ascending: true }).order("currency_code", { ascending: true }).order("payment_method", { ascending: true }).limit(500),
      service.from("countries").select("id,iso2,name,is_active").order("country_name", { ascending: true }).limit(250),
    ]);
    if (providers.error || configs.error || countries.error) throw new Error("The payment gateway registry could not be loaded.");
    const providerById = new Map((providers.data ?? []).map((item) => [item.id, item]));
    const safeConfigs = (configs.data ?? []).map((item) => {
      const provider = providerById.get(item.provider_id);
      return {
        ...item,
        credential_secret_configured: typeof item.credential_secret_name === "string"
          ? Boolean(Deno.env.get(item.credential_secret_name)?.trim())
          : false,
        credential_secret_name: undefined,
        provider_code: provider?.provider_code ?? "unknown",
        provider_name: provider?.provider_name ?? "Unregistered provider",
        provider_active: provider?.is_active === true,
        provider_maintenance_mode: provider?.maintenance_mode === true,
        supports_collections: provider?.supports_collections === true,
        supports_webhooks: provider?.supports_webhooks === true,
        supports_payment_verification: provider?.supports_payment_verification === true,
        adapter_available: isPaymentAdapterRegistered(provider?.provider_code ?? ""),
      };
    });
    return successResponse({
      providers: (providers.data ?? []).map((provider) => ({ ...provider, adapter_available: isPaymentAdapterRegistered(provider.provider_code) })),
      routes: safeConfigs,
      countries: countries.data ?? [],
      safety: {
        credentials_are_never_returned: true,
        existing_payments_keep_their_assigned_gateway: true,
        primary_route_is_selected_per_country_currency_and_payment_method: true,
      },
    }, "Payment gateway registry loaded.", { requestId: context.requestId, cacheControl: "no-store" });
  }

  const parsed = await parseJsonRequest(request, 4096);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return badRequestResponse("A valid JSON object is required.", { requestId: context.requestId });
  }
  const body = parsed as Record<string, unknown>;
  const requestKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (body.action === "register_gateway_route") {
    const allowed = new Set(["action","provider_code","provider_name","provider_description","country_id","currency_code","payment_method","credential_secret_name","reason"]);
    if (Object.keys(body).some(key => !allowed.has(key))
        || typeof body.provider_code !== "string" || !/^[a-z0-9][a-z0-9_-]{1,39}$/.test(body.provider_code)
        || typeof body.provider_name !== "string" || body.provider_name.trim().length < 2 || body.provider_name.trim().length > 100
        || typeof body.provider_description !== "string" || body.provider_description.trim().length < 10 || body.provider_description.trim().length > 500
        || typeof body.country_id !== "string" || !UUID.test(body.country_id)
        || typeof body.currency_code !== "string" || !/^[A-Z]{3}$/.test(body.currency_code)
        || typeof body.payment_method !== "string" || !["card","bank_transfer","bank_account","ussd","mobile_money","wallet","other"].includes(body.payment_method)
        || typeof body.credential_secret_name !== "string" || !/^[A-Z][A-Z0-9_]{2,100}$/.test(body.credential_secret_name)
        || typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 1000
        || !UUID.test(requestKey)) {
      return badRequestResponse("Provide valid gateway details, country, currency, payment method, secret name and a reason of at least 20 characters.", { requestId: context.requestId });
    }
    const registration = await service.rpc("admin_register_payment_gateway_route", {
      p_actor_user_id: user.id,
      p_provider_code: body.provider_code,
      p_provider_name: body.provider_name.trim(),
      p_provider_description: body.provider_description.trim(),
      p_country_id: body.country_id,
      p_currency_code: body.currency_code,
      p_payment_method: body.payment_method,
      p_credential_secret_name: body.credential_secret_name,
      p_reason: body.reason.trim(),
      p_request_id: requestKey,
    });
    if (registration.error) {
      const code = (registration.error as { code?: string }).code;
      if (code === "42501") return forbiddenResponse("You are not authorised to register payment gateways.", { requestId: context.requestId });
      if (code === "22023" || code === "23505") return badRequestResponse(registration.error.message || "The gateway registration details are invalid or already exist.", { requestId: context.requestId });
      if (code === "55000") return conflictResponse(registration.error.message || "The selected country or currency is not available.", { requestId: context.requestId });
      throw new Error("The payment gateway route could not be registered.");
    }
    return successResponse(registration.data, "Gateway route registered as disabled and non-primary. Its reviewed adapter and server secret must be installed before activation.", { requestId: context.requestId, cacheControl: "no-store" });
  }
  if (Object.keys(body).some(key => !["action","provider_config_id","enabled","reason","expected_updated_at"].includes(key))
      || !["set_primary","set_enabled"].includes(String(body.action))
      || (body.action === "set_enabled" && typeof body.enabled !== "boolean")
      || typeof body.provider_config_id !== "string" || !UUID.test(body.provider_config_id)
      || typeof body.reason !== "string" || body.reason.trim().length < 20 || body.reason.trim().length > 1000
      || typeof body.expected_updated_at !== "string" || !Number.isFinite(Date.parse(body.expected_updated_at))) {
    return badRequestResponse("Choose an enabled gateway route and provide a reason of at least 20 characters.", { requestId: context.requestId });
  }
  if (!UUID.test(requestKey)) {
    return badRequestResponse("A UUID Idempotency-Key header is required.", { requestId: context.requestId });
  }
  const selectedRoute = await service.from("payment_provider_configs")
    .select("provider_id,credential_secret_name")
    .eq("id", body.provider_config_id)
    .maybeSingle();
  if (selectedRoute.error || !selectedRoute.data) {
    return notFoundResponse("The selected payment route could not be found.", { requestId: context.requestId });
  }
  const selectedProvider = await service.from("payment_providers")
    .select("provider_code")
    .eq("id", selectedRoute.data.provider_id)
    .maybeSingle();
  if (selectedProvider.error || !selectedProvider.data) {
    return notFoundResponse("The selected payment gateway could not be found.", { requestId: context.requestId });
  }
  if ((body.action === "set_primary" || body.enabled === true) &&
      !isPaymentAdapterRegistered(selectedProvider.data.provider_code)) {
    return conflictResponse("This gateway is registered in Rewario but its reviewed server-side payment adapter is not installed yet.", { requestId: context.requestId });
  }
  const secretName = selectedRoute.data.credential_secret_name;
  if ((body.action === "set_primary" || body.enabled === true) &&
      (typeof secretName !== "string" || !/^[A-Z][A-Z0-9_]{2,100}$/.test(secretName) || !Deno.env.get(secretName)?.trim())) {
    return conflictResponse("The gateway's server-side credential is not configured. Add its secret in Supabase before activating or selecting it as primary.", { requestId: context.requestId });
  }
  const rpcName = body.action === "set_primary"
    ? "admin_set_primary_payment_route"
    : "admin_set_payment_route_enabled";
  const rpcArgs = body.action === "set_primary"
    ? {
        p_actor_user_id: user.id,
        p_provider_config_id: body.provider_config_id,
        p_reason: body.reason.trim(),
        p_request_id: requestKey,
        p_expected_updated_at: body.expected_updated_at,
      }
    : {
        p_actor_user_id: user.id,
        p_provider_config_id: body.provider_config_id,
        p_enabled: body.enabled,
        p_reason: body.reason.trim(),
        p_request_id: requestKey,
        p_expected_updated_at: body.expected_updated_at,
      };
  const result = await service.rpc(rpcName, rpcArgs);
  if (result.error) {
    const code = (result.error as { code?: string }).code;
    if (code === "42501") return forbiddenResponse("You are not authorised to change payment gateway routing.", { requestId: context.requestId });
    if (code === "P0002") return notFoundResponse("The selected payment route could not be found.", { requestId: context.requestId });
    if (code === "40001") return conflictResponse("The selected route changed while you were viewing it. Refresh the gateway registry and try again.", { requestId: context.requestId });
    if (code === "55000") return conflictResponse(result.error.message || "The selected gateway route is not eligible to become primary.", { requestId: context.requestId });
    if (code === "22023" || code === "23505") return badRequestResponse("The route change request is invalid or its idempotency key was reused.", { requestId: context.requestId });
    throw new Error("The primary payment gateway could not be changed.");
  }
  return successResponse(result.data, body.action === "set_primary" ? "Primary payment gateway changed and the action was audited. Existing payments remain assigned to their original gateway." : "Payment gateway route activation changed and the action was audited.", {
    requestId: context.requestId, cacheControl: "no-store",
  });
}, { functionName: "admin-payment-providers", allowedMethods: ["GET","POST"] });

Deno.serve(handler);
