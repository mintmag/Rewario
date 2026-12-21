import { getVerifiedUser } from "/js/auth.js";
import { getSupabaseClient } from "/js/supabase.js";
import { watchForSignOut } from "/js/session-guard.js";
import { getWalletServiceStatus, loadWalletOverview } from "/js/services/wallet.service.js";

const status = document.querySelector("#wallet-status");
try {
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    watchForSignOut(getSupabaseClient(), () => globalThis.location.replace("/auth/login.html"));
    const readiness = getWalletServiceStatus();
    try { await loadWalletOverview(); }
    catch (error) {
      status.textContent = "Your Rewario Credit account is not available just yet. Please check back soon.";
      status.dataset.kind = "info";
    }
    if (readiness.directTableAccess !== false) throw new Error("Wallet access configuration is invalid.");
  }
} catch (error) {
  status.textContent = "Please sign in to view your Rewario Credit account.";
  status.dataset.kind = "error";
}
