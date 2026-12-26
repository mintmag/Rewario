import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createAuditService } from "../_shared/audit-service.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { beginIdempotentOperation, completeIdempotentOperation, failIdempotentOperation, type IdempotencyExecution } from "../_shared/idempotency.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createSupabaseIdempotencyStore, createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertAllowedKeys, assertObject, optionalString, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";
import { createdResponse, jsonResponse } from "../_shared/response.ts";

const POLICY = { name: "corporate-campaign-create", limit: 8, windowSeconds: 300 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CAMPAIGN_TYPES = new Set(["employee_appreciation","customer_appreciation","festive_gifting","birthday","anniversary","wedding","graduation","employee_reward","customer_reward","business_event","bulk_gifting","custom"]);
const GIFTING_SERVICES = new Set(["digital_gifts","physical_surprises","mixed"]);

function getIdempotencyKey(request: Request) {
  const key = request.headers.get("Idempotency-Key")?.trim() || "";
  if (key.length < 16 || key.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new ValidationError("A valid request reference is required.", [{ path: "headers.Idempotency-Key", message: "Provide a unique key containing 16–200 safe characters." }]);
  }
  return key;
}

function parseInput(value: unknown) {
  assertObject(value);
  assertAllowedKeys(value, ["corporate_account_id","campaign_name","campaign_description","campaign_type","gifting_service","brand_profile_id","starts_at","ends_at","planned_recipient_count","corporate_card_branding_enabled","digital_card_design_id","physical_card_design_id"]);
  const accountId = requiredString(value, "corporate_account_id", { minLength: 36, maxLength: 36 });
  if (!UUID.test(accountId)) throw new ValidationError("Choose a valid business account.");
  const name = requiredString(value, "campaign_name", { minLength: 2, maxLength: 140 });
  const description = optionalString(value, "campaign_description", { maxLength: 1000 }) ?? null;
  const type = optionalString(value, "campaign_type", { maxLength: 40 }) ?? "custom";
  const service = optionalString(value, "gifting_service", { maxLength: 30 }) ?? "mixed";
  if (!CAMPAIGN_TYPES.has(type)) throw new ValidationError("Choose a valid campaign type.");
  if (!GIFTING_SERVICES.has(service)) throw new ValidationError("Choose a valid gifting service.");
  const digitalCardDesignId = optionalString(value, "digital_card_design_id", { maxLength: 36 });
  const physicalCardDesignId = optionalString(value, "physical_card_design_id", { maxLength: 36 });
  if (digitalCardDesignId && !UUID.test(digitalCardDesignId)) throw new ValidationError("Choose a valid digital card design.");
  if (physicalCardDesignId && !UUID.test(physicalCardDesignId)) throw new ValidationError("Choose a valid physical card design.");
  if ((service === "digital_gifts" || service === "mixed") && !digitalCardDesignId) throw new ValidationError("Choose the digital Value Gift Card design for this campaign.");
  if ((service === "physical_surprises" || service === "mixed") && !physicalCardDesignId) throw new ValidationError("Choose the physical Rewario Surprises card design for this campaign.");
  const brandId = optionalString(value, "brand_profile_id", { maxLength: 36 });
  if (brandId && !UUID.test(brandId)) throw new ValidationError("Choose a valid brand profile.");
  const startsAt = optionalString(value, "starts_at", { maxLength: 64 });
  const endsAt = optionalString(value, "ends_at", { maxLength: 64 });
  const parseDate = (date: string | undefined, field: string) => {
    if (!date) return null;
    if (!/(Z|[+-]\d{2}:\d{2})$/i.test(date) || !Number.isFinite(Date.parse(date))) {
      throw new ValidationError("Campaign dates must include a valid timezone.", [{ path: field, message: "Use an ISO date with timezone." }]);
    }
    return new Date(date).toISOString();
  };
  const start = parseDate(startsAt, "starts_at");
  const end = parseDate(endsAt, "ends_at");
  if (start && end && Date.parse(end) <= Date.parse(start)) throw new ValidationError("The campaign end must be after its start.");
  const cardBrandingValue = value.corporate_card_branding_enabled ?? false;
  if (typeof cardBrandingValue !== "boolean") throw new ValidationError("Corporate card co-branding must be enabled or disabled.");
  if (cardBrandingValue && !brandId) throw new ValidationError("Choose an approved company brand profile to apply co-branding to corporate gift cards.");
  const countValue: unknown = value.planned_recipient_count ?? 0;
  if (typeof countValue !== "number" || !Number.isSafeInteger(countValue) || countValue < 0 || countValue > 10000) throw new ValidationError("Enter a planned recipient count from 0 to 10,000.");
  return { accountId, name, description, type, service, brandId: brandId || null, startsAt: start, endsAt: end, plannedRecipientCount: countValue, corporateCardBrandingEnabled: cardBrandingValue, digitalCardDesignId: digitalCardDesignId || null, physicalCardDesignId: physicalCardDesignId || null };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 16 * 1024);
  const input = parseInput(body);
  const key = getIdempotencyKey(request);
  const service = createSupabaseServiceRoleClient();
  const idempotencyStore = createSupabaseIdempotencyStore(service);

  await requireRateLimit({ policy: POLICY, identifier: getUserRateLimitIdentifier(user.id), store: createSupabaseRateLimitStore(service) });
  const decision = await beginIdempotentOperation({ key, operation: "corporate-campaign-draft", userId: user.id, requestBody: body, store: idempotencyStore });
  if (decision.status === "replay") {
    return jsonResponse({ success: true, message: "Campaign draft already created.", data: decision.responseBody, requestId: context.requestId }, { status: decision.responseStatus, requestId: context.requestId });
  }

  const execution: IdempotencyExecution<unknown> = decision;
  const reference = "RWC-" + execution.keyHash.slice(-12).toUpperCase();
  let campaignMayHaveCommitted = false;
  try {
    const { data: account, error: accountError } = await service.from("corporate_accounts")
      .select("id,owner_user_id,account_status,verification_status,default_currency_code")
      .eq("id", input.accountId).maybeSingle();
    if (accountError || !account) throw Object.assign(new Error("The business account could not be found."), { status: 404, code: "CORPORATE_ACCOUNT_NOT_FOUND" });
    if (account.account_status !== "active" || account.verification_status !== "verified") {
      throw Object.assign(new Error("Your business account must be verified before you can create a campaign."), { status: 403, code: "CORPORATE_ACCOUNT_NOT_VERIFIED" });
    }

    let role = account.owner_user_id === user.id ? "owner" : "";
    if (!role) {
      const { data: member, error: memberError } = await service.from("corporate_members")
        .select("member_role,member_status").eq("corporate_account_id", input.accountId)
        .eq("user_id", user.id).eq("member_status", "active").maybeSingle();
      if (memberError || !member) throw Object.assign(new Error("You do not have permission to manage this business account."), { status: 403, code: "CORPORATE_MEMBERSHIP_REQUIRED" });
      role = member.member_role;
    }
    if (!["owner","business_admin","campaign_manager"].includes(role)) {
      throw Object.assign(new Error("Your business role does not allow campaign creation."), { status: 403, code: "CORPORATE_CAMPAIGN_PERMISSION_DENIED" });
    }

    let approvedBrandSnapshot: Record<string, unknown> | null = null;
    if (input.brandId) {
      const { data: brand, error: brandError } = await service.from("corporate_brand_profiles")
        .select("id,brand_name,logo_storage_bucket,logo_storage_path,primary_color,secondary_color,accent_color,approved_sender_name,approved_signature,approved_at,is_active")
        .eq("id", input.brandId)
        .eq("corporate_account_id", input.accountId).maybeSingle();
      if (brandError || !brand || !brand.is_active || !brand.approved_at) throw new ValidationError("Choose an active, approved brand profile belonging to this business account.");
      approvedBrandSnapshot = {
        id: brand.id,
        brand_name: brand.brand_name,
        logo_storage_bucket: brand.logo_storage_bucket,
        logo_storage_path: brand.logo_storage_path,
        primary_color: brand.primary_color,
        secondary_color: brand.secondary_color,
        accent_color: brand.accent_color,
        approved_sender_name: brand.approved_sender_name,
        approved_signature: brand.approved_signature,
        approved_at: brand.approved_at,
      };
    }
    const resolveCampaignCardDesign = async (designId: string | null, contextType: "digital_gift" | "physical_surprise") => {
      if (!designId) return null;
      const result = await service.from("gift_card_designs")
        .select("id,design_code,design_name,design_version,aspect_ratio,layout_config,theme_config,typography_config,decoration_config,supported_contexts")
        .eq("id", designId).eq("is_active", true).eq("publication_status", "published")
        .contains("supported_contexts", ["corporate_gift", contextType]).maybeSingle();
      if (result.error || !result.data) throw new ValidationError("One of the selected corporate card designs is no longer published.");
      return {
        id: result.data.id, code: result.data.design_code, name: result.data.design_name,
        version: result.data.design_version, aspect_ratio: result.data.aspect_ratio,
        layout: result.data.layout_config, theme: result.data.theme_config,
        typography: result.data.typography_config, decoration: result.data.decoration_config,
        rewario_logo_required: true, rewario_logo_placement: "back",
      };
    };
    const [digitalDesignSnapshot, physicalDesignSnapshot] = await Promise.all([
      resolveCampaignCardDesign(input.digitalCardDesignId, "digital_gift"),
      resolveCampaignCardDesign(input.physicalCardDesignId, "physical_surprise"),
    ]);
    const campaignSettings: Record<string, unknown> = {
      card_designs: { digital: digitalDesignSnapshot, physical: physicalDesignSnapshot },
      rewar io_identity_required: true,
    };
    delete campaignSettings["rewar io_identity_required"];
    campaignSettings.rewario_identity_required = true;
    campaignSettings.rewario_logo_required = true;
    if (input.corporateCardBrandingEnabled) {
      campaignSettings.corporate_card_branding = {
        enabled: true,
        brand_profile_snapshot: approvedBrandSnapshot,
        rewario_identity_required: true,
        rewario_logo_required: true,
        rewario_logo_placement: "back",
        company_logo_placement: "front_or_inside",
        snapshot_created_at: new Date().toISOString(),
      };
    }

    const existing = await service.from("corporate_gifting_campaigns")
      .select("id,campaign_reference,campaign_name,campaign_description,campaign_type,gifting_service,campaign_status,starts_at,ends_at,planned_recipient_count,currency_code,created_at,created_by,corporate_account_id,campaign_settings")
      .eq("campaign_reference", reference).maybeSingle();
    if (existing.error) throw new Error("The campaign request could not be checked.");
    let campaign = existing.data;
    if (campaign) {
      if (campaign.created_by !== user.id || campaign.corporate_account_id !== input.accountId) throw new Error("The campaign reference is already in use.");
      const savedSettings = (campaign.campaign_settings as Record<string, any> | null) ?? {};
      const savedCardBranding = Boolean(savedSettings.corporate_card_branding?.enabled);
      if (savedCardBranding !== input.corporateCardBrandingEnabled ||
          savedSettings.card_designs?.digital?.id !== (digitalDesignSnapshot?.id ?? null) ||
          savedSettings.card_designs?.physical?.id !== (physicalDesignSnapshot?.id ?? null)) {
        throw new Error("The campaign reference is already associated with different card design or branding choices.");
      }
      campaignMayHaveCommitted = true;
    } else {
      const { data, error } = await service.from("corporate_gifting_campaigns").insert({
        corporate_account_id: input.accountId, campaign_reference: reference, campaign_name: input.name,
        campaign_description: input.description, campaign_type: input.type, gifting_service: input.service, brand_profile_id: input.brandId,
        currency_code: account.default_currency_code || "NGN", starts_at: input.startsAt, ends_at: input.endsAt,
        planned_recipient_count: input.plannedRecipientCount, campaign_status: "draft", created_by: user.id,
        campaign_settings: campaignSettings,
      }).select("id,campaign_reference,campaign_name,campaign_description,campaign_type,gifting_service,campaign_status,starts_at,ends_at,planned_recipient_count,currency_code,created_at,created_by,corporate_account_id,campaign_settings").single();
      if (error || !data) throw new Error("The campaign draft could not be created.");
      campaign = data;
      campaignMayHaveCommitted = true;
    }

    if (!campaign) throw new Error("The campaign draft could not be confirmed.");
    const savedSettings = (campaign.campaign_settings ?? {}) as Record<string, any>;
    const publicCampaign = { ...campaign, corporate_card_branding_enabled: Boolean(savedSettings.corporate_card_branding?.enabled) };
    delete (publicCampaign as Record<string, unknown>).campaign_settings;

    await createAuditService(service).record({
      category: "customer", action: "created", outcome: "success",
      actor: { type: "customer", id: user.id },
      resource: { type: "other", id: campaign.id, name: campaign.campaign_reference },
      description: "A verified corporate account member created a campaign draft.",
      request: { requestId: context.requestId, correlationId: context.requestId, method: request.method, path: new URL(request.url).pathname },
      metadata: { corporate_account_id: input.accountId, campaign_status: "draft", campaign_type: input.type, gifting_service: input.service, corporate_card_branding_enabled: input.corporateCardBrandingEnabled },
    });
    await completeIdempotentOperation(execution, idempotencyStore, 201, publicCampaign);
    return createdResponse(publicCampaign, "Your campaign draft has been created. It is not approved or funded yet.", { requestId: context.requestId });
  } catch (error) {
    if (!campaignMayHaveCommitted) {
      try {
        const recovery = await service.from("corporate_gifting_campaigns").select("id")
          .eq("campaign_reference", reference).maybeSingle();
        campaignMayHaveCommitted = recovery.error ? true : Boolean(recovery.data);
      } catch { campaignMayHaveCommitted = true; }
    }
    if (!campaignMayHaveCommitted) await failIdempotentOperation(execution, idempotencyStore).catch(() => undefined);
    throw error;
  }
}, { functionName: "corporate-campaigns", allowedMethods: ["POST"] });

Deno.serve(handler);
