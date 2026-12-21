import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getRewardsServiceStatus, loadRewardsOverview } from "/js/services/rewards.service.js";

const status = document.querySelector("#rewards-status");
try {
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    const readiness = getRewardsServiceStatus();
    try { await loadRewardsOverview(); }
    catch (error) {
      status.textContent = "Your Rewario Rewards account is not available just yet. Please check back soon.";
      status.dataset.kind = "info";
    }
    if (readiness.automaticPointDecay !== false) throw new Error("Rewards policy configuration is invalid.");
  }
} catch (error) {
  status.textContent = "Please sign in to view your rewards.";
  status.dataset.kind = "error";
}
