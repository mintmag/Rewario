import { getSupabaseClient } from "../supabase.js";
import { getRuntimeConfig } from "../config.js";
import { invokeAuthenticatedFunction } from "./edge-functions.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function client() {
  if (!getRuntimeConfig().supabasePublishableKey) {
    const error = new Error("Corporate gifting is not available just yet.");
    error.code = "CORPORATE_SERVICE_NOT_CONFIGURED";
    throw error;
  }
  return getSupabaseClient();
}

async function requireCorporateMember(accountId) {
  if (!UUID.test(accountId || "")) throw new TypeError("Choose a valid business account.");
  const supabase = client();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user?.id) throw new Error("Please sign in to access your business account.");
  const { data: membership, error } = await supabase.from("corporate_members")
    .select("corporate_account_id,member_role,member_status")
    .eq("corporate_account_id", accountId).eq("user_id", auth.user.id)
    .eq("member_status", "active").maybeSingle();
  if (error || !membership) {
    const { data: account, error: ownerError } = await supabase.from("corporate_accounts")
      .select("id,account_reference,legal_business_name,trading_name,owner_user_id,account_status,verification_status,default_currency_code")
      .eq("id", accountId).eq("owner_user_id", auth.user.id).maybeSingle();
    if (ownerError || !account) throw new Error("You do not have access to this business account.");
    return { supabase, user: auth.user, account };
  }
  const { data: account, error: accountError } = await supabase.from("corporate_accounts")
    .select("id,owner_user_id,account_status,verification_status")
    .eq("id", accountId).maybeSingle();
  if (accountError || !account) throw new Error("The business account could not be loaded.");
  return { supabase, user: auth.user, account, membership };
}

export async function listMyCorporateAccounts() {
  const supabase = client();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user?.id) throw new Error("Please sign in to view your business accounts.");
  const [owned, memberships] = await Promise.all([
    supabase.from("corporate_accounts").select("id,account_reference,legal_business_name,trading_name,account_status,verification_status,default_currency_code,created_at").eq("owner_user_id", auth.user.id).order("created_at", { ascending: false }),
    supabase.from("corporate_members").select("corporate_account_id,member_role,member_status").eq("user_id", auth.user.id).eq("member_status", "active")
  ]);
  if (owned.error || memberships.error) throw new Error("Your business accounts could not be loaded.");
  const ids = [...new Set([...(owned.data || []).map(x => x.id), ...(memberships.data || []).map(x => x.corporate_account_id)])];
  if (!ids.length) return [];
  const { data, error } = await supabase.from("corporate_accounts")
    .select("id,account_reference,legal_business_name,trading_name,account_status,verification_status,default_currency_code,created_at")
    .in("id", ids).order("created_at", { ascending: false });
  if (error) throw new Error("Your business accounts could not be loaded.");
  return data || [];
}

export async function getCorporateWorkspace(accountId) {
  const { supabase, account, membership } = await requireCorporateMember(accountId);
  const [brands, campaigns] = await Promise.all([
    supabase.from("corporate_brand_profiles")
      .select("id,brand_name,logo_storage_bucket,logo_storage_path,primary_color,secondary_color,accent_color,approved_sender_name,approved_signature,is_default,is_active,approved_at")
      .eq("corporate_account_id", accountId).eq("is_active", true).order("created_at", { ascending: false }),
    supabase.from("corporate_gifting_campaigns")
      .select("id,campaign_reference,campaign_name,campaign_description,campaign_type,campaign_status,starts_at,ends_at,planned_recipient_count,currency_code,created_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(50)
  ]);
  if (brands.error || campaigns.error) throw new Error("Your corporate workspace could not be loaded.");
  const safeBrands = await Promise.all((brands.data || []).map(async brand => {
    const { logo_storage_bucket: bucket, logo_storage_path: path, ...publicBrand } = brand;
    let logo_url = null;
    if (typeof bucket === "string" && typeof path === "string" &&
        /^[a-z0-9][a-z0-9._-]{0,62}$/.test(bucket) &&
        /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,511}$/.test(path)) {
      const { data: signed, error } = await supabase.storage.from(bucket).createSignedUrl(path, 600);
      if (!error && signed?.signedUrl) logo_url = signed.signedUrl;
    }
    return { ...publicBrand, logo_url };
  }));
  return { account, membership: membership || { member_role: "owner" }, brands: safeBrands, campaigns: campaigns.data || [] };
}

export async function createCorporateCampaign(accountId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Campaign details are required.");
  const campaignName = String(input.campaignName || "").trim();
  if (campaignName.length < 2 || campaignName.length > 140) throw new TypeError("Enter a campaign name between 2 and 140 characters.");
  const allowedTypes = new Set(["employee_appreciation","customer_appreciation","festive_gifting","birthday","anniversary","wedding","graduation","employee_reward","customer_reward","business_event","bulk_gifting","custom"]);
  const allowedServices = new Set(["digital_gifts","physical_surprises","mixed"]);
  const campaignType = input.campaignType || "custom";
  const giftingService = input.giftingService || "mixed";
  const campaignDescription = String(input.campaignDescription || "").trim();
  if (campaignDescription.length > 1000) throw new TypeError("Campaign description must be 1,000 characters or fewer.");
  if (!allowedTypes.has(campaignType) || !allowedServices.has(giftingService)) throw new TypeError("Choose a valid campaign type and gifting service.");
  await requireCorporateMember(accountId);
  return invokeAuthenticatedFunction("corporate-campaigns", {
    corporate_account_id: accountId,
    campaign_name: campaignName,
    campaign_description: campaignDescription || null,
    campaign_type: campaignType,
    gifting_service: giftingService,
    brand_profile_id: input.brandProfileId || null,
    starts_at: input.startsAt || null,
    ends_at: input.endsAt || null,
    planned_recipient_count: input.plannedRecipientCount ?? 0,
  }, input.idempotencyKey || ("corporate-campaign-" + crypto.randomUUID()));
}

export async function getCorporateServiceStatus() {
  return Object.freeze({ status: "campaign_drafts_enabled", campaignCreationEnabled: true, bulkGiftingEnabled: false });
}
