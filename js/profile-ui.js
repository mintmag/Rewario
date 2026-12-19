import { getRuntimeConfig } from "./config.js";
import { getSupabaseClient } from "./supabase.js";
import { createProfileService } from "./services/profile.service.js";
import { watchForSignOut } from "./session-guard.js";
import { getPublicErrorMessage, showStatusMessage } from "./error-handler.js";

const form = document.querySelector("[data-profile-form]");
const status = document.querySelector("[data-profile-status]");
const submit = form?.querySelector('button[type="submit"]');

function setValue(name, value) {
  const control = form?.elements.namedItem(name);
  if (control) control.value = value ?? "";
}

function readValue(name) {
  return form?.elements.namedItem(name)?.value ?? "";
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
