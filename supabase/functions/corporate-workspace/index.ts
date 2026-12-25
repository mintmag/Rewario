import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { getUserRateLimitIdentifier, requireRateLimit } from "../_shared/rate-limit.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { createSupabaseServiceRoleClient, createSupabaseUserClient } from "../_shared/supabase.ts";
import { assertAllowedKeys, assertObject, parseJsonRequest, requiredString, ValidationError } from "../_shared/validation.ts";
import { jsonResponse } from "../_shared/response.ts";

const POLICY = { name: "corporate-workspace-read", limit: 60, windowSeconds: 60 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINANCE_ROLES = new Set(["owner", "business_admin", "finance_manager"]);
const APPROVAL_ROLES = new Set(["owner", "business_admin", "approver"]);

function parseInput(value: unknown) {
  assertObject(value);
  assertAllowedKeys(value, ["corporate_account_id"]);
  const accountId = requiredString(value, "corporate_account_id", { minLength: 36, maxLength: 36 });
  if (!UUID.test(accountId)) throw new ValidationError("Choose a valid business account.");
  return accountId;
}

function groupCount<T extends Record<string, unknown>>(rows: T[], key: keyof T): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const value = String(row[key] ?? "unknown");
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

async function signBrandLogo(service: ReturnType<typeof createSupabaseServiceRoleClient>, brand: Record<string, unknown>) {
  const bucket = typeof brand.logo_storage_bucket === "string" ? brand.logo_storage_bucket : "";
  const path = typeof brand.logo_storage_path === "string" ? brand.logo_storage_path : "";
  let logoUrl: string | null = null;
  if (/^[a-z0-9][a-z0-9._-]{0,62}$/.test(bucket) &&
      /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,511}$/.test(path)) {
    const { data, error } = await service.storage.from(bucket).createSignedUrl(path, 600);
    if (!error && data?.signedUrl) logoUrl = data.signedUrl;
  }
  const { logo_storage_bucket: _bucket, logo_storage_path: _path, ...safeBrand } = brand;
  return { ...safeBrand, logo_url: logoUrl };
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const body = await parseJsonRequest(request, 8 * 1024);
  const accountId = parseInput(body);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  const { data: account, error: accountError } = await service.from("corporate_accounts")
    .select("id,account_reference,legal_business_name,trading_name,country_code,state_code,city_code,account_status,verification_status,default_currency_code,owner_user_id")
    .eq("id", accountId).maybeSingle();
  if (accountError || !account) {
    throw Object.assign(new Error("The business account could not be found."), { status: 404, code: "CORPORATE_ACCOUNT_NOT_FOUND" });
  }

  let memberRole = account.owner_user_id === user.id ? "owner" : "";
  if (!memberRole) {
    const { data: membership, error: membershipError } = await service.from("corporate_members")
      .select("member_role,member_status")
      .eq("corporate_account_id", accountId)
      .eq("user_id", user.id)
      .eq("member_status", "active")
      .maybeSingle();
    if (membershipError || !membership) {
      throw Object.assign(new Error("You do not have access to this business account."), { status: 403, code: "CORPORATE_MEMBERSHIP_REQUIRED" });
    }
    memberRole = membership.member_role;
  }

  const financeAccess = FINANCE_ROLES.has(memberRole);
  const approvalAccess = APPROVAL_ROLES.has(memberRole);
  const [
    campaignResult, brandResult, budgetResult, departmentResult, billingResult,
    listResult, batchResult, importResult, eventResult, memberResult,
  ] = await Promise.all([
    service.from("corporate_gifting_campaigns")
      .select("id,campaign_reference,campaign_name,campaign_description,campaign_type,gifting_service,campaign_status,starts_at,ends_at,planned_recipient_count,currency_code,created_at,campaign_settings")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(50),
    service.from("corporate_brand_profiles")
      .select("id,brand_name,logo_storage_bucket,logo_storage_path,primary_color,secondary_color,accent_color,approved_sender_name,approved_signature,is_default,is_active,approved_at")
      .eq("corporate_account_id", accountId).eq("is_active", true).order("created_at", { ascending: false }),
    service.from("corporate_campaign_budgets")
      .select("campaign_id,currency_code,allocated_amount_minor,reserved_amount_minor,spent_amount_minor,released_amount_minor,budget_status,approved_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(100),
    service.from("corporate_departments")
      .select("id,department_name,department_code,description,is_active")
      .eq("corporate_account_id", accountId).eq("is_active", true).order("department_name"),
    financeAccess
      ? service.from("corporate_billing_profiles").select("id,billing_name,billing_email,country_code,currency_code,is_default,is_active").eq("corporate_account_id", accountId).eq("is_active", true).order("is_default", { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    service.from("corporate_recipient_lists")
      .select("id,list_name,description,recipient_category,recipient_count,is_active,created_at")
      .eq("corporate_account_id", accountId).eq("is_active", true).order("created_at", { ascending: false }).limit(100),
    service.from("corporate_gift_batches")
      .select("id,batch_reference,campaign_id,batch_type,batch_status,total_recipients,successful_items,failed_items,total_amount_minor,currency_code,scheduled_at,created_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(100),
    service.from("corporate_recipient_import_jobs")
      .select("id,recipient_list_id,campaign_id,file_format,import_status,total_rows,valid_rows,invalid_rows,imported_rows,created_at,completed_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(100),
    service.from("corporate_account_events")
      .select("event_type,entity_type,created_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(100),
    service.from("corporate_members")
      .select("member_role,member_status")
      .eq("corporate_account_id", accountId).eq("member_status", "active"),
  ]);

  const requiredResults = [campaignResult, brandResult, budgetResult, departmentResult, billingResult, listResult, batchResult, importResult, eventResult, memberResult];
  if (requiredResults.some(result => result.error)) {
    throw Object.assign(new Error("The business workspace could not be loaded. Please try again."), { status: 503, code: "CORPORATE_WORKSPACE_UNAVAILABLE" });
  }
  const campaigns = campaignResult.data ?? [];
  const campaignIds = campaigns.map(item => item.id);
  let approvals: Array<Record<string, unknown>> = [];
  let recipientStatusCounts: Record<string, Record<string, number>> = {};
  if (campaignIds.length) {
    const [approvalResult, recipientResult] = await Promise.all([
      approvalAccess
        ? service.from("corporate_campaign_approvals").select("campaign_id,approval_stage,approval_role,approval_status,decided_at").in("campaign_id", campaignIds).order("approval_stage")
        : Promise.resolve({ data: [], error: null }),
      service.from("corporate_campaign_recipients").select("campaign_id,recipient_status").in("campaign_id", campaignIds),
    ]);
    if (approvalResult.error || recipientResult.error) {
      throw Object.assign(new Error("Campaign progress could not be loaded."), { status: 503, code: "CORPORATE_CAMPAIGN_PROGRESS_UNAVAILABLE" });
    }
    approvals = approvalResult.data ?? [];
    for (const row of recipientResult.data ?? []) {
      const campaignKey = String(row.campaign_id);
      recipientStatusCounts[campaignKey] ??= {};
      const state = String(row.recipient_status ?? "unknown");
      recipientStatusCounts[campaignKey][state] = (recipientStatusCounts[campaignKey][state] ?? 0) + 1;
    }
  }

  const brands = await Promise.all((brandResult.data ?? []).map((brand) => signBrandLogo(service, brand as Record<string, unknown>)));
  const safeBudgets = (budgetResult.data ?? []).map((budget) => financeAccess ? budget : ({
    campaign_id: budget.campaign_id,
    currency_code: budget.currency_code,
    budget_status: budget.budget_status,
    approved_at: budget.approved_at,
  }));
  const safeBatches = (batchResult.data ?? []).map((batch) => financeAccess ? batch : ({
    id: batch.id,
    batch_reference: batch.batch_reference,
    campaign_id: batch.campaign_id,
    batch_type: batch.batch_type,
    batch_status: batch.batch_status,
    total_recipients: batch.total_recipients,
    successful_items: batch.successful_items,
    failed_items: batch.failed_items,
    scheduled_at: batch.scheduled_at,
    created_at: batch.created_at,
  }));
  const memberCounts = groupCount(memberResult.data ?? [], "member_role");
  const safeEvents = (eventResult.data ?? []).map(event => ({
    event_type: event.event_type,
    entity_type: event.entity_type,
    created_at: event.created_at,
  }));

  return jsonResponse({
    success: true,
    message: "Corporate workspace loaded.",
    data: {
      account: {
        id: account.id,
        account_reference: account.account_reference,
        legal_business_name: account.legal_business_name,
        trading_name: account.trading_name,
        country_code: account.country_code,
        state_code: account.state_code,
        city_code: account.city_code,
        account_status: account.account_status,
        verification_status: account.verification_status,
        default_currency_code: account.default_currency_code,
      },
      membership: { member_role: memberRole },
      brands,
      campaigns: campaigns.map(campaign => {
        const settings = (campaign.campaign_settings ?? {}) as Record<string, any>;
        const { campaign_settings: _privateSettings, ...safeCampaign } = campaign;
        return {
          ...safeCampaign,
          corporate_envelope_branding_enabled: Boolean(settings.corporate_envelope_branding?.enabled),
          recipient_status_counts: recipientStatusCounts[campaign.id] ?? {},
        };
      }),
      budgets: safeBudgets,
      approvals,
      departments: departmentResult.data ?? [],
      billing_profiles: billingResult.data ?? [],
      recipient_lists: listResult.data ?? [],
      gift_batches: safeBatches,
      recipient_import_jobs: importResult.data ?? [],
      member_role_counts: memberCounts,
      events: safeEvents,
      permissions: {
        can_view_finances: financeAccess,
        can_view_approvals: approvalAccess,
        can_manage_campaigns: ["owner","business_admin","campaign_manager"].includes(memberRole),
      },
    },
    requestId: context.requestId,
  }, { status: 200, requestId: context.requestId });
}, { functionName: "corporate-workspace", allowedMethods: ["POST"] });

Deno.serve(handler);
