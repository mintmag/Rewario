import {
  requestPasswordReset,
  signInWithPassword,
  signUp,
  updatePassword,
} from "./auth.js";
import { getAuthErrorMessage } from "./auth-errors.js";

const form = document.querySelector("[data-auth-form]");
const message = document.querySelector("[data-auth-message]");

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
        globalThis.location.replace("/customer/dashboard.html");
      } else if (action === "signup") {
        const { data, error } = await signUp({
          email: field("email"),
          password: field("password"),
          displayName: field("displayName"),
        });
        if (error) throw error;
        if (data.session) globalThis.location.replace("/customer/dashboard.html");
        else announce("Your account request was received. Check your email to confirm your address before signing in.", "success");
      } else if (action === "forgot-password") {
        const { error } = await requestPasswordReset(field("email"));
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
