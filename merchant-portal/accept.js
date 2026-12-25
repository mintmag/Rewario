import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";

const config = getRuntimeConfig(), supabase = getSupabaseClient();
const status = document.querySelector("#accept-auth-status");
const loginLink = document.querySelector("#accept-login-link");
const signupLink = document.querySelector("#accept-signup-link");
const form = document.querySelector("#accept-invitation-form");
const tokenInput = document.querySelector("#accept-invitation-token");
const resultText = document.querySelector("#accept-result");
const portalLink = document.querySelector("#accept-portal-link");
const checkSessionButton = document.querySelector("#accept-check-session");

const queryToken = new URLSearchParams(location.search).get("token") || "";
if (/^[A-Za-z0-9_-]{40,64}$/.test(queryToken)) {
  tokenInput.value = queryToken;
  history.replaceState(null, "", location.pathname);
}
async function getToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) return null;
  return data.session.access_token;
}
async function start() {
  const token = await getToken();
  if (!token) {
    status.textContent = "Sign in to the Rewario account whose verified email address received this invitation. Keep this page open while you sign in.";
    loginLink.hidden = false;
    signupLink.hidden = false;
    checkSessionButton.hidden = false;
    return;
  }
  status.textContent = "Your Rewario account is signed in. Confirm the invitation token below.";
  loginLink.hidden = true;
  signupLink.hidden = true;
  checkSessionButton.hidden = true;
  form.hidden = false;
}
checkSessionButton.addEventListener("click", () => start());
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const invitationToken = tokenInput.value.trim();
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(invitationToken)) {
    resultText.textContent = "The invitation token format is invalid."; return;
  }
  const submit = form.querySelector("button[type=submit]"); submit.disabled = true;
  try {
    const accessToken = await getToken();
    if (!accessToken) throw new Error("Sign in to Rewario before accepting this invitation.");
    const response = await fetch(new URL("/functions/v1/merchant-portal-access", config.supabaseUrl), {
      method: "POST", headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ invitationToken }), cache: "no-store", credentials: "omit", redirect: "error",
    });
    let payload; try { payload = await response.json(); } catch { throw new Error("The invitation service returned an unreadable response."); }
    if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The invitation could not be accepted.");
    resultText.textContent = payload.message || "Invitation accepted.";
    tokenInput.value = ""; form.hidden = true; portalLink.hidden = false;
  } catch (error) { resultText.textContent = error instanceof Error ? error.message : "The invitation could not be accepted."; }
  finally { submit.disabled = false; }
});
supabase.auth.onAuthStateChange((_event, session) => {
  if (session?.access_token) {
    status.textContent = "Your Rewario account is signed in. Confirm the invitation token below.";
    loginLink.hidden = true;
    signupLink.hidden = true;
    checkSessionButton.hidden = true;
    form.hidden = false;
  }
});
await start();
