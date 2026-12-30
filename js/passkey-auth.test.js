const auth = await Deno.readTextFile("js/auth.js");
const client = await Deno.readTextFile("js/supabase.js");
const login = await Deno.readTextFile("auth/login.html");
const authUi = await Deno.readTextFile("js/auth-ui.js");
const profile = await Deno.readTextFile("customer/account/profile.html");
const profileUi = await Deno.readTextFile("js/profile-ui.js");

Deno.test("passkey authentication is enabled in the shared browser client", () => {
  if (!client.includes("experimental: { passkey: true }")) throw new Error("Supabase Auth passkey opt-in is missing.");
  if (!client.includes("@supabase/supabase-js@2.120.1")) throw new Error("Pinned Supabase SDK version was unexpectedly changed.");
});

Deno.test("login exposes discoverable passkey sign-in with a secure-browser gate", () => {
  if (!login.includes("data-passkey-signin")) throw new Error("Passkey sign-in control is missing.");
  if (!authUi.includes("signInWithPasskey()") || !authUi.includes("globalThis.isSecureContext")) throw new Error("Passkey sign-in is not wired or lacks a secure-context check.");
  if (!authUi.includes('passkeyButton.hidden = false;') || !authUi.includes("Passkeys are not supported in this browser")) throw new Error("Passkey control must remain visible and explain unsupported browsers.");
  if (!auth.includes("auth.signInWithPasskey()")) throw new Error("Shared passkey sign-in method is missing.");
});

Deno.test("signed-in customers can register a passkey from account security", () => {
  if (!profile.includes("data-passkey-register")) throw new Error("Passkey registration control is missing.");
  if (!profileUi.includes("registerPasskey()")) throw new Error("Passkey registration is not wired.");
  if (!auth.includes("auth.registerPasskey()")) throw new Error("Shared passkey registration method is missing.");
});

Deno.test("Rewario does not handle biometric templates or fingerprint images", () => {
  const combined = [auth, client, login, authUi, profile, profileUi].join("\n");
  if (/fingerprint[_ -]?(image|template|data)|face[_ -]?(scan|template|data)/i.test(combined)) {
    throw new Error("Application code must never collect or store biometric data.");
  }
});

const signup = await Deno.readTextFile("auth/signup.html");
const authErrors = await Deno.readTextFile("js/auth-errors.js");

Deno.test("login and signup provide independent Google OAuth entry points", () => {
  if (!login.includes('data-google-auth')) throw new Error("Google login control is missing.");
  if (!signup.includes('data-google-auth')) throw new Error("Google signup control is missing.");
  if (!login.includes('type="submit">Sign in</button>')) throw new Error("Independent password login button is missing.");
  if (!signup.includes('class="button button-secondary button-full auth-switch-button" href="/auth/login.html"')) throw new Error("Standalone login button is missing from signup.");
  if (!signup.includes('type="submit">Create account</button>')) throw new Error("Independent email signup button is missing.");
  if (!auth.includes('provider: "google"') || !auth.includes("signInWithOAuth")) throw new Error("Google OAuth provider method is missing.");
  if (!authUi.includes('googleButton.addEventListener("click"')) throw new Error("Google button is not wired.");
});

Deno.test("authentication errors explain when passkeys or Google are not enabled", () => {
  if (!authErrors.includes("passkey_disabled")) throw new Error("Passkey setup error is not explained.");
  if (!authErrors.includes("provider_disabled")) throw new Error("Google provider setup error is not explained.");
});
