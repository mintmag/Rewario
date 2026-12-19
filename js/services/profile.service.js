import { getVerifiedUser } from "../auth.js";
import { normalizeNigeriaPhone, validateRequiredText } from "../validation.js";

const PROFILE_FIELDS = Object.freeze(["first_name", "last_name", "display_name", "phone_e164", "preferred_language", "time_zone"]);

export function createProfileService({ supabase }) {
  if (!supabase?.from || !supabase?.auth) throw new TypeError("An authenticated Supabase client is required.");

  async function currentProfile() {
    const user = await getVerifiedUser();
    if (!user) throw new Error("Sign in to view your profile.");
    const { data, error } = await supabase.from("profiles")
      .select("id,first_name,last_name,display_name,phone_e164,preferred_language,time_zone,created_at,updated_at")
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async function updateProfile(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Profile details are invalid.");
    const user = await getVerifiedUser();
    if (!user) throw new Error("Sign in to update your profile.");

    const firstName = input.first_name ? validateRequiredText(input.first_name, "First name", 80) : null;
    const lastName = input.last_name ? validateRequiredText(input.last_name, "Last name", 80) : null;
    const displayName = validateRequiredText(input.display_name, "Display name", 120);
    if (!displayName.valid) throw new TypeError(displayName.error);

    const phone = typeof input.phone_e164 === "string" && input.phone_e164.trim()
      ? normalizeNigeriaPhone(input.phone_e164)
      : null;
    if (input.phone_e164 && !phone) throw new TypeError("Enter a valid Nigerian phone number.");

    const preferredLanguage = typeof input.preferred_language === "string" ? input.preferred_language.trim() : "en";
    if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(preferredLanguage)) throw new TypeError("Choose a valid language code.");
    const timeZone = typeof input.time_zone === "string" ? input.time_zone.trim() : "Africa/Lagos";
    try { new Intl.DateTimeFormat("en", { timeZone }); } catch { throw new TypeError("Choose a valid time zone."); }

    const changes = {
      first_name: firstName?.valid ? firstName.value : null,
      last_name: lastName?.valid ? lastName.value : null,
      display_name: displayName.value,
      phone_e164: phone,
      preferred_language: preferredLanguage,
      time_zone: timeZone,
    };
    const { data, error } = await supabase.from("profiles")
      .update(changes)
      .eq("id", user.id)
      .select("id,first_name,last_name,display_name,phone_e164,preferred_language,time_zone,created_at,updated_at")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Your profile could not be updated. Refresh and try again.");
    return data;
  }

  return Object.freeze({ currentProfile, updateProfile });
}

export { PROFILE_FIELDS };
