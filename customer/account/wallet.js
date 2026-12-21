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
      status.textContent = error instanceof Error ? error.message : "Rewario Credit is not available yet.";
      status.dataset.kind = "info";
    }
    if (readiness.directTableAccess !== false) throw new Error("Wallet access configuration is invalid.");
  }
} catch (error) {
  status.textContent = error instanceof Error ? error.message : "Please sign in to view Rewario Credit.";
  status.dataset.kind = "error";
}
