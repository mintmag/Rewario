import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { jsonResponse } from "../_shared/response.ts";

const POLICY = { name: "admin-partner-services-directory", limit: 20, windowSeconds: 900 };
const forbidden = (requestId: string) => new Response(JSON.stringify({
  success: false,
  message: "Only the global Super Admin can view partner integration governance.",
  request_id: requestId,
}), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const handler = createEdgeHandler(async (request, context) => {
  const user = await requireAuthenticatedUser(request, createSupabaseUserClient(request));
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });
  const { data: ownRole, error: roleError } = await service.from("user_roles")
    .select("role_key")
    .eq("user_id", user.id)
    .eq("role_key", "super_admin")
    .eq("scope_type", "global")
    .eq("scope_id", "*")
    .maybeSingle();
  if (roleError) throw new Error("Partner service permissions could not be verified.");
  if (!ownRole) return forbidden(context.requestId);

  const action = request.headers.get("X-Rewario-Action") ?? "";
  if (action === "record-pilot-acceptance") {
    let body: unknown;
    try { body = await request.json(); } catch { return jsonResponse({ success: false, message: "A valid JSON request is required.", requestId: context.requestId }, { status: 400, requestId: context.requestId }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ success: false, message: "The pilot acceptance request is invalid.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    }
    const value = body as Record<string, unknown>;
    const allowed = ["providerId","termsConfirmed","contactName","contactTitle","contactEmail","contactPhone","acceptanceChannel","evidenceReference","identityCheckMethod","identityCheckNote"];
    const email = typeof value.contactEmail === "string" ? value.contactEmail.trim().toLowerCase() : "";
    const phone = typeof value.contactPhone === "string" ? value.contactPhone.trim() : "";
    if (Object.keys(value).some(key => !allowed.includes(key)) ||
      typeof value.providerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.providerId) || value.termsConfirmed !== true ||
      typeof value.contactName !== "string" || value.contactName.trim().length < 2 || value.contactName.trim().length > 150 ||
      (value.contactTitle !== undefined && value.contactTitle !== null && typeof value.contactTitle !== "string") ||
      (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || (!email && !phone) ||
      (value.contactEmail !== undefined && value.contactEmail !== null && typeof value.contactEmail !== "string") ||
      (value.contactPhone !== undefined && value.contactPhone !== null && typeof value.contactPhone !== "string") ||
      !["email","whatsapp","phone","in_person","web_form"].includes(String(value.acceptanceChannel)) ||
      !["phone","email","website","in_person","known_referral","basic_document"].includes(String(value.identityCheckMethod)) ||
      typeof value.identityCheckNote !== "string" || value.identityCheckNote.trim().length < 10 || value.identityCheckNote.trim().length > 1000 ||
      (value.evidenceReference !== undefined && value.evidenceReference !== null && typeof value.evidenceReference !== "string")) {
      return jsonResponse({ success: false, message: "Provide the provider contact, acceptance channel and proportionate basic-check details.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    }
    const result = await service.rpc("record_partner_service_provider_pilot_acceptance", {
      p_admin_user_id: user.id, p_provider_id: value.providerId, p_terms_version: "rewario-pilot-terms-v1",
      p_contact_name: value.contactName.trim(), p_contact_title: typeof value.contactTitle === "string" ? value.contactTitle.trim() : null,
      p_contact_email: email || null, p_contact_phone: phone || null,
      p_acceptance_channel: value.acceptanceChannel, p_evidence_reference: typeof value.evidenceReference === "string" ? value.evidenceReference.trim() : null,
      p_identity_check_method: value.identityCheckMethod, p_identity_check_note: value.identityCheckNote.trim(),
      p_request_id: context.requestId,
    });
    if (result.error) {
      const code = (result.error as { code?: string }).code;
      const status = code === "42501" ? 403 : code === "23505" ? 409 : code === "22023" ? 400 : 500;
      return jsonResponse({ success: false, message: status === 403 ? "Only the Global Super Admin may record partner pilot acceptance." : status === 409 ? "An active pilot acceptance already exists for this provider." : status === 400 ? "The provider is not eligible for pilot participation or the acceptance details are invalid." : "Partner pilot acceptance could not be recorded.", requestId: context.requestId }, { status, requestId: context.requestId });
    }
    return jsonResponse({ success: true, message: "Partner pilot acceptance recorded and the supervised provider agreement activated.", data: Array.isArray(result.data) ? result.data[0] : result.data, requestId: context.requestId }, { status: 201, requestId: context.requestId });
  }

  if (action === "move-to-standard") {
    let body: unknown;
    try { body = await request.json(); } catch { return jsonResponse({ success: false, message: "A valid JSON request is required.", requestId: context.requestId }, { status: 400, requestId: context.requestId }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return jsonResponse({ success: false, message: "The progression request is invalid.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    const value = body as Record<string, unknown>;
    if (Object.keys(value).some(key => !["acceptanceId","reason"].includes(key)) ||
      typeof value.acceptanceId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.acceptanceId) ||
      typeof value.reason !== "string" || value.reason.trim().length < 10 || value.reason.trim().length > 1000) {
      return jsonResponse({ success: false, message: "A pilot acceptance ID and progression reason are required.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    }
    const result = await service.rpc("revoke_partner_service_provider_pilot_acceptance", {
      p_admin_user_id: user.id, p_acceptance_id: value.acceptanceId,
      p_reason: value.reason.trim(), p_request_id: context.requestId,
    });
    if (result.error) {
      const code = (result.error as { code?: string }).code;
      const status = code === "42501" ? 403 : code === "22023" ? 400 : 500;
      return jsonResponse({ success: false, message: status === 403 ? "Only the Global Super Admin may progress this provider." : status === 400 ? "The pilot acceptance is no longer active or the reason is invalid." : "The provider could not be moved to standard onboarding.", requestId: context.requestId }, { status, requestId: context.requestId });
    }
    return jsonResponse({ success: true, message: "Pilot acceptance revoked. The provider is suspended pending standard verification and agreement review.", data: Array.isArray(result.data) ? result.data[0] : result.data, requestId: context.requestId }, { status: 200, requestId: context.requestId });
  }

  if (action === "create-pilot-prospect") {
    let body: unknown;
    try { body = await request.json(); } catch { return jsonResponse({ success: false, message: "A valid JSON request is required.", requestId: context.requestId }, { status: 400, requestId: context.requestId }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return jsonResponse({ success: false, message: "The prospect request is invalid.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    const value = body as Record<string, unknown>;
    const allowed = ["providerName","providerType","countryCode","websiteUrl","publicDescription"];
    let website: string | null = null;
    if (typeof value.websiteUrl === "string" && value.websiteUrl.trim()) {
      try {
        const parsed = new URL(value.websiteUrl.trim());
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) throw new Error();
        website = parsed.href;
      } catch { return jsonResponse({ success: false, message: "Partner websites must use a valid HTTPS URL.", requestId: context.requestId }, { status: 400, requestId: context.requestId }); }
    } else if (value.websiteUrl !== undefined && value.websiteUrl !== null && typeof value.websiteUrl !== "string") {
      return jsonResponse({ success: false, message: "The partner website is invalid.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    }
    if (Object.keys(value).some(key => !allowed.includes(key)) ||
      typeof value.providerName !== "string" || value.providerName.trim().length < 2 || value.providerName.trim().length > 180 ||
      !["airline","travel_agency","hotel","ride_hailing","transport_operator","car_rental","experience_provider","other"].includes(String(value.providerType)) ||
      typeof value.countryCode !== "string" || !/^[A-Z]{2}$/.test(value.countryCode.trim().toUpperCase()) ||
      (typeof value.publicDescription === "string" && value.publicDescription.trim().length > 2000) ||
      (value.publicDescription !== undefined && value.publicDescription !== null && typeof value.publicDescription !== "string")) {
      return jsonResponse({ success: false, message: "Enter a provider name, type and active country. Website and description are optional.", requestId: context.requestId }, { status: 400, requestId: context.requestId });
    }
    const result = await service.rpc("create_partner_service_provider_prospect", {
      p_admin_user_id: user.id, p_provider_name: value.providerName.trim(), p_provider_type: String(value.providerType),
      p_country_code: value.countryCode.trim().toUpperCase(), p_website_url: website,
      p_public_description: typeof value.publicDescription === "string" ? value.publicDescription.trim() : null,
      p_request_id: context.requestId,
    });
    if (result.error) {
      const code = (result.error as { code?: string }).code;
      const status = code === "42501" ? 403 : code === "22023" ? 400 : 500;
      return jsonResponse({ success: false, message: status === 403 ? "Only the Global Super Admin may create a partner prospect." : status === 400 ? "The provider details or country are invalid." : "The partner prospect could not be created.", requestId: context.requestId }, { status, requestId: context.requestId });
    }
    return jsonResponse({ success: true, message: "Partner prospect created. Contact them and record pilot acceptance when they agree to the terms.", data: Array.isArray(result.data) ? result.data[0] : result.data, requestId: context.requestId }, { status: 201, requestId: context.requestId });
  }

  const [providerResult, categoryResult, integrationResult, agreementResult, offerResult, pilotAcceptanceResult] = await Promise.all([
    service.from("partner_service_providers")
      .select("id,provider_code,provider_name,provider_type,registration_country_code,website_url,public_description,provider_status,verification_status,verification_level,approved_at,created_at,updated_at")
      .order("provider_name").limit(500),
    service.from("partner_service_categories")
      .select("id,category_code,category_name,parent_category_id,service_type,description,display_order,is_active")
      .order("display_order").limit(500),
    service.from("partner_service_integrations")
      .select("id,provider_id,integration_name,integration_type,environment,authentication_method,supported_operations,integration_status,updated_at,last_successful_request_at,last_failed_request_at,last_health_check_at,health_status,timeout_seconds,retry_limit,rate_limit_per_minute,credential_secret_name,webhook_secret_name")
      .order("provider_id").limit(1000),
    service.from("partner_service_agreements")
      .select("id,provider_id,agreement_reference,agreement_type,agreement_status,effective_from,effective_until,approved_at,commercial_terms")
      .order("provider_id").limit(1000),
    service.from("partner_service_offers")
      .select("id,provider_id,category_id,offer_code,offer_name,fulfilment_type,booking_mode,currency_code,offer_status,updated_at,requires_customer_details,requires_identity_verification,requires_provider_confirmation,cancellation_supported,refund_supported,published_at")
      .order("provider_id").limit(1000),
    service.from("partner_service_provider_pilot_acceptances")
      .select("id,provider_id,acceptance_reference,terms_version,accepted_at,review_due_at,revoked_at,revocation_reason")
      .order("accepted_at", { ascending: false }).limit(1000),
  ]);
  if ([providerResult,categoryResult,integrationResult,agreementResult,offerResult,pilotAcceptanceResult].some(result => result.error)) {
    throw Object.assign(new Error("Partner service governance data could not be loaded."), { status: 503, code: "PARTNER_SERVICE_DIRECTORY_UNAVAILABLE" });
  }
  const offerIds = (offerResult.data ?? []).map(offer => offer.id);
  const availabilityResult = offerIds.length
    ? await service.from("partner_service_offer_availability")
      .select("offer_id,country_code,state_code,city_code,availability_status,available_from,available_until")
      .in("offer_id", offerIds)
    : { data: [], error: null };
  if (availabilityResult.error) {
    throw Object.assign(new Error("Partner offer availability could not be loaded."), { status: 503, code: "PARTNER_SERVICE_AVAILABILITY_UNAVAILABLE" });
  }

  const integrations = (integrationResult.data ?? []).map(item => ({
    id: item.id,
    provider_id: item.provider_id,
    integration_name: item.integration_name,
    integration_type: item.integration_type,
    environment: item.environment,
    authentication_method: item.authentication_method,
    supported_operations: item.supported_operations,
    integration_status: item.integration_status,
    health_status: item.health_status,
    last_health_check_at: item.last_health_check_at,
    last_successful_request_at: item.last_successful_request_at,
    last_failed_request_at: item.last_failed_request_at,
    timeout_seconds: item.timeout_seconds,
    retry_limit: item.retry_limit,
    rate_limit_per_minute: item.rate_limit_per_minute,
    credentials_configured: Boolean(item.credential_secret_name),
    webhook_secret_configured: Boolean(item.webhook_secret_name),
  }));
  const providers = (providerResult.data ?? []).map(provider => ({
    ...provider,
    integrations: integrations.filter(item => item.provider_id === provider.id),
    agreements: (agreementResult.data ?? []).filter(item => item.provider_id === provider.id),
    pilot_acceptance: (pilotAcceptanceResult.data ?? []).find(item => item.provider_id === provider.id) ?? null,
    offers: (offerResult.data ?? []).filter(item => item.provider_id === provider.id).map(offer => ({
      ...offer,
      availability: (availabilityResult.data ?? []).filter(item => item.offer_id === offer.id),
    })),
  }));
  return jsonResponse({
    success: true,
    message: "Partner service governance directory loaded.",
    data: {
      providers,
      categories: categoryResult.data ?? [],
      summary: {
        provider_count: providers.length,
        active_provider_count: providers.filter(item => item.provider_status === "active").length,
        approved_provider_count: providers.filter(item => item.provider_status === "approved" || item.provider_status === "active").length,
        integration_count: integrations.length,
        active_integration_count: integrations.filter(item => item.integration_status === "active").length,
        healthy_integration_count: integrations.filter(item => item.health_status === "healthy").length,
        offer_count: (offerResult.data ?? []).length,
        published_offer_count: (offerResult.data ?? []).filter(item => item.offer_status === "published").length,
      },
    },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "admin-partner-services-directory", allowedMethods: ["POST"] });

Deno.serve(handler);
