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
      .select("id,owner_user_id,account_status,verification_status")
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
      .select("id,brand_name,primary_color,secondary_color,accent_color,approved_sender_name,approved_signature,is_default,is_active,approved_at")
      .eq("corporate_account_id", accountId).eq("is_active", true).order("created_at", { ascending: false }),
    supabase.from("corporate_gifting_campaigns")
      .select("id,campaign_reference,campaign_name,campaign_type,campaign_status,start_at,end_at,budget_limit_minor,currency_code,created_at")
      .eq("corporate_account_id", accountId).order("created_at", { ascending: false }).limit(50)
  ]);
  if (brands.error || campaigns.error) throw new Error("Your corporate workspace could not be loaded.");
  return { account, membership: membership || { member_role: "owner" }, brands: brands.data || [], campaigns: campaigns.data || [] };
}

export async function createCorporateCampaign(accountId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Campaign details are required.");
  const name = String(input.campaignName || "").trim();
  if (name.length < 2 || name.length > 140) throw new TypeError("Enter a campaign name between 2 and 140 characters.");
  const roles = new Set(["owner", "business_admin", "campaign_manager"]);
  const { membership, account } = await requireCorporateMember(accountId);
  const role = membership?.member_role || "owner";
  if (!roles.has(role)) throw new Error("Your business role does not allow campaign creation.");
  if (account.account_status !== "active" || account.verification_status !== "verified") {
    throw new Error("Your business account must be verified before campaigns can be created.");
  }
  // Campaign writes are deliberately routed through a privileged, audited server action.
  return invokeAuthenticatedFunction("corporate-campaigns", {
    action: "create",
    corporate_account_id: accountId,
    campaign_name: name,
    campaign_type: input.campaignType || "one_time",
    brand_profile_id: input.brandProfileId || null,
    start_at: input.startAt || null,
    end_at: input.endAt || null,
    budget_limit_minor: input.budgetLimitMinor ?? null,
    currency_code: "NGN",
  });
}

export async function getCorporateServiceStatus() {
  return Object.freeze({ status: "workspace_read_only", campaignCreationEnabled: false, bulkGiftingEnabled: false });
}
