import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
import { getVerifiedUser } from "/js/auth.js";
import { watchForSignOut } from "/js/session-guard.js";
import { mountNotificationInbox } from "/js/notifications.js";
import { getPublicErrorMessage, showStatusMessage } from "/js/error-handler.js";

const root = document.querySelector("#customer-notifications");
const status = document.querySelector("#notifications-page-status");
let stopWatchingSession;

try {
  const config = getRuntimeConfig();
  const supabase = getSupabaseClient();
  const user = await getVerifiedUser();
  if (!user) {
    globalThis.location.replace("/auth/login.html");
  } else {
    mountNotificationInbox({ root, supabase, supabaseUrl: config.supabaseUrl });
    stopWatchingSession = watchForSignOut(supabase, () => {
      stopWatchingSession?.();
      globalThis.location.replace("/auth/login.html");
    });
  }
} catch (error) {
  showStatusMessage(
    status,
    getPublicErrorMessage(error, "Your notifications could not be loaded. Please try again."),
    { kind: "error" }
  );
}
