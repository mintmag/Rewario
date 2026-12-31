import {
  requestPasswordReset,
  signInWithPassword,
  signInWithPasskey,
  signUp,
  updatePassword,
} from "./auth.js";
import { getAuthErrorMessage } from "./auth-errors.js";

const form = document.querySelector("[data-auth-form]");
const message = document.querySelector("[data-auth-message]");
const passkeyButton = document.querySelector("[data-passkey-signin]");
function postAuthDestination() {
  const requested = new URLSearchParams(globalThis.location.search).get("returnTo");
  return requested === "/merchant/" || requested === "/supplier/"
    ? requested : "/customer/dashboard.html";
}
const destination = postAuthDestination();
const signUpLink = document.querySelector('.auth-links a[href="/auth/signup.html"]');
const signInLink = document.querySelector('.auth-links a[href="/auth/login.html"]');
const forgotLink = document.querySelector('.auth-links a[href="/auth/forgot-password.html"]');
if (signUpLink && destination !== "/customer/dashboard.html") {
  signUpLink.href = "/auth/signup.html?returnTo=" + encodeURIComponent(destination);
}
if (signInLink && destination !== "/customer/dashboard.html") {
  signInLink.href = "/auth/login.html?returnTo=" + encodeURIComponent(destination);
}
if (forgotLink && destination !== "/customer/dashboard.html") {
  forgotLink.href = "/auth/forgot-password.html?returnTo=" + encodeURIComponent(destination);
}

if (passkeyButton) {
  const supported = globalThis.isSecureContext && !!globalThis.PublicKeyCredential && !!globalThis.navigator?.credentials;
  passkeyButton.hidden = !supported;
  passkeyButton.addEventListener("click", async () => {
    passkeyButton.disabled = true;
    announce("Follow the security prompt on your device…");
    try {
      const { error } = await signInWithPasskey();
      if (error) throw error;
      globalThis.location.replace(destination);
    } catch (error) {
      announce(getAuthErrorMessage(error, "login") || "Passkey sign-in could not be completed. Try your email and password.", "error");
    } finally {
      passkeyButton.disabled = false;
    }
  });
}

function announce(text, kind = "info") {
  if (!message) return;
  message.textContent = text;
  message.dataset.kind = kind;
  message.hidden = !text;
}

function field(name) {
  return form?.elements.namedItem(name)?.value ?? "";
}

if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    announce("Please wait…");
    try {
      const action = form.dataset.authForm;
      if (action === "login") {
        const { error } = await signInWithPassword({ email: field("email"), password: field("password") });
        if (error) throw error;
        globalThis.location.replace(destination);
      } else if (action === "signup") {
        const { data, error } = await signUp({
          email: field("email"),
          password: field("password"),
          displayName: field("displayName"),
          returnTo: destination,
        });
        if (error) throw error;
        if (data.session) globalThis.location.replace(destination);
        else announce("Your account request was received. Check your email to confirm your address before signing in.", "success");
      } else if (action === "forgot-password") {
        const resetPath = destination === "/customer/dashboard.html"
          ? undefined : "/auth/reset-password.html?returnTo=" + encodeURIComponent(destination);
        const { error } = await requestPasswordReset(field("email"), resetPath);
        if (error) throw error;
        announce("If an account matches that email, a password-reset link will be sent. Check your inbox.", "success");
      } else if (action === "reset-password") {
        const password = field("password");
        if (password !== field("confirmPassword")) throw new Error("The passwords do not match.");
        const { error } = await updatePassword(password);
        if (error) throw error;
        announce("Your password has been updated. You can now sign in.", "success");
        form.reset();
      } else {
        throw new Error("This authentication action is not supported.");
      }
    } catch (error) {
      announce(getAuthErrorMessage(error, form.dataset.authForm), "error");
    } finally {
      if (submit) submit.disabled = false;
    }
  });
}
