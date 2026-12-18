import { getRuntimeConfig } from "./config.js";
import { getSupabaseClient } from "./supabase.js";
import { getVerifiedUser, signOut } from "./auth.js";
import { mountNotificationInbox } from "./notifications.js";
import { mountSentGiftsHistory } from "./sent-gifts.js";
import { getPublicErrorMessage, showStatusMessage } from "./error-handler.js";

const status = document.querySelector("#dashboard-status");
const logout = document.querySelector("#sign-out");
function showError(error) {
  showStatusMessage(status, getPublicErrorMessage(error, "Your dashboard could not be loaded. Please try again."), {kind:"error"});
}

try {
  const config = getRuntimeConfig();
  const supabase = getSupabaseClient();
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    const welcome = document.querySelector(".dashboard-welcome h1");
    if (welcome) welcome.textContent = "Welcome back.";
    mountSentGiftsHistory({
      root: document.querySelector("#sent-gifts-history"),
      supabase,
      supabaseUrl: config.supabaseUrl,
    });
    mountNotificationInbox({
      root: document.querySelector("#notification-inbox"),
      supabase,
      supabaseUrl: config.supabaseUrl,
    });
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session) globalThis.location.replace("/auth/login.html");
    });
  }
} catch (error) {
  showError(error instanceof Error ? error.message : "Your dashboard could not be loaded.");
}

logout?.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const { error } = await signOut();
    if (error) throw error;
    globalThis.location.replace("/auth/login.html");
  } catch (error) {
    showError(error instanceof Error ? error.message : "You could not be signed out.");
    logout.disabled = false;
  }
});
