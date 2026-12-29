import { getRuntimeConfig } from "./config.js";
import { getSupabaseClient } from "./supabase.js";
import { createProfileService } from "./services/profile.service.js";
import { watchForSignOut } from "./session-guard.js";
import { getPublicErrorMessage, showStatusMessage } from "./error-handler.js";
import { registerPasskey } from "./auth.js";

const form = document.querySelector("[data-profile-form]");
const status = document.querySelector("[data-profile-status]");
const submit = form?.querySelector('button[type="submit"]');
const pinForm = document.querySelector("[data-transaction-pin-form]");
const pinStatus = document.querySelector("[data-transaction-pin-status]");
const pinSubmit = pinForm?.querySelector("[data-transaction-pin-submit]");
const currentPinField = pinForm?.querySelector("[data-current-pin-field]");
const currentPinInput = pinForm?.elements.namedItem("current_pin");
const newPinInput = pinForm?.elements.namedItem("new_pin");
const confirmPinInput = pinForm?.elements.namedItem("confirm_pin");
const reauthButton = pinForm?.querySelector("[data-transaction-pin-reauth]");

function setValue(name, value) {
  const control = form?.elements.namedItem(name);
  if (control) control.value = value ?? "";
}

function readValue(name) {
  return form?.elements.namedItem(name)?.value ?? "";
}

function setPinStatus(message, kind = "info") {
  if (!pinStatus) return;
  pinStatus.textContent = message;
  pinStatus.dataset.kind = kind;
}

async function readFunctionError(error, fallback) {
  try {
    const response = error?.context;
    if (response && typeof response.clone === "function") {
      const payload = await response.clone().json();
      return payload?.message || payload?.error?.message || fallback;
    }
  } catch { /* Use the safe fallback below. */ }
  return error?.message || fallback;
}

async function loadTransactionPinStatus(supabase) {
  if (!pinForm) return;
  setPinStatus("Checking your transaction PIN…");
  try {
    const { data, error } = await supabase.functions.invoke("manage-transaction-pin", {
      body: { action: "status" },
    });
    if (error) throw error;
    const configured = data?.data?.configured === true;
    if (currentPinField) currentPinField.hidden = !configured;
    if (currentPinInput) currentPinInput.required = configured;
    if (pinSubmit) pinSubmit.textContent = configured ? "Change transaction PIN" : "Create transaction PIN";
    setPinStatus(
      configured
        ? "A transaction PIN is active on your account. You will be asked to confirm it when you complete a protected purchase."
        : "No transaction PIN has been created yet. Set one before making your first protected purchase.",
      configured ? "success" : "info",
    );
    pinForm.hidden = false;
  } catch (error) {
    setPinStatus(await readFunctionError(error, "Your transaction PIN status could not be loaded. Please try again."), "error");
    pinForm.hidden = false;
  }
}

if (form) {
  try {
    getRuntimeConfig();
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    if (!data?.user?.id) {
      globalThis.location.replace("/auth/login.html");
    } else {
      watchForSignOut(supabase, () => globalThis.location.replace("/auth/login.html"));
      const service = createProfileService({ supabase });
      const profile = await service.currentProfile();
      if (!profile) throw new Error("Your profile is not ready yet. Please try again shortly.");
      for (const name of ["first_name", "last_name", "display_name", "phone_e164", "preferred_language", "time_zone"]) {
        setValue(name, profile[name]);
      }
      form.hidden = false;
      await loadTransactionPinStatus(supabase);
    }
  } catch (error) {
    showStatusMessage(status, getPublicErrorMessage(error, "Your profile could not be loaded. Please try again."), { kind: "error" });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit) submit.disabled = true;
    showStatusMessage(status, "Saving your profile…");
    try {
      const service = createProfileService({ supabase: getSupabaseClient() });
      await service.updateProfile({
        first_name: readValue("first_name"),
        last_name: readValue("last_name"),
        display_name: readValue("display_name"),
        phone_e164: readValue("phone_e164"),
        preferred_language: readValue("preferred_language"),
        time_zone: readValue("time_zone"),
      });
      showStatusMessage(status, "Your profile has been updated.", { kind: "success" });
    } catch (error) {
      showStatusMessage(status, getPublicErrorMessage(error, error instanceof TypeError ? error.message : "Your profile could not be saved. Please try again."), { kind: "error" });
    } finally {
      if (submit) submit.disabled = false;
    }
  });
}

if (pinForm) {
  pinForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pinSubmit) pinSubmit.disabled = true;
    if (reauthButton) reauthButton.hidden = true;
    setPinStatus("Securing your transaction PIN…");
    try {
      const newPin = newPinInput?.value ?? "";
      const confirmPin = confirmPinInput?.value ?? "";
      const currentPin = currentPinInput?.value ?? "";
      if (!/^\d{6}$/.test(newPin)) throw new Error("Enter a six-digit transaction PIN.");
      if (newPin !== confirmPin) throw new Error("The two PIN entries do not match.");
      const changing = currentPinField?.hidden === false;
      if (changing && !/^\d{6}$/.test(currentPin)) throw new Error("Enter your current six-digit transaction PIN.");
      const { data, error } = await getSupabaseClient().functions.invoke("manage-transaction-pin", {
        body: {
          action: changing ? "change" : "setup",
          ...(changing ? { current_pin: currentPin } : {}),
          new_pin: newPin,
          confirm_pin: confirmPin,
        },
      });
      if (error) throw error;
      if (data?.success !== true || data?.data?.configured !== true) {
        throw new Error(data?.message || "Your transaction PIN could not be saved. Please try again.");
      }
      setPinStatus(changing ? "Your transaction PIN has been changed." : "Your transaction PIN has been created.", "success");
      await loadTransactionPinStatus(getSupabaseClient());
    } catch (error) {
      const message = await readFunctionError(error, "Your transaction PIN could not be saved. Please try again.");
      setPinStatus(message, "error");
      if (/sign in again|recent authentication/i.test(message) && reauthButton) reauthButton.hidden = false;
    } finally {
      if (currentPinInput) currentPinInput.value = "";
      if (newPinInput) newPinInput.value = "";
      if (confirmPinInput) confirmPinInput.value = "";
      if (pinSubmit) pinSubmit.disabled = false;
    }
  });

  reauthButton?.addEventListener("click", async () => {
    reauthButton.disabled = true;
    try {
      await getSupabaseClient().auth.signOut({ scope: "local" });
      globalThis.location.assign("/auth/login.html?returnTo=%2Fcustomer%2Faccount%2Fprofile.html");
    } catch {
      setPinStatus("Please sign out, sign in again, then return to Account Security.", "error");
      reauthButton.disabled = false;
    }
  });
}

const passkeyButton = document.querySelector("[data-passkey-register]");
if (passkeyButton) {
  const supported = globalThis.isSecureContext && !!globalThis.PublicKeyCredential && !!globalThis.navigator?.credentials;
  passkeyButton.disabled = !supported;
  if (!supported) passkeyButton.textContent = "Passkeys are not available on this device";
  passkeyButton.addEventListener("click", async () => {
    passkeyButton.disabled = true;
    showStatusMessage(status, "Follow the security prompt on your device…");
    try {
      const { data, error } = await registerPasskey();
      if (error) throw error;
      showStatusMessage(status, "Your passkey has been added. You can use your device's fingerprint, face recognition or screen lock to sign in.", { kind: "success" });
      passkeyButton.textContent = data?.friendly_name ? "Passkey added: " + data.friendly_name : "Passkey added";
    } catch (error) {
      showStatusMessage(status, getPublicErrorMessage(error, "A passkey could not be added. Please try again."), { kind: "error" });
    } finally {
      passkeyButton.disabled = false;
    }
  });
}
