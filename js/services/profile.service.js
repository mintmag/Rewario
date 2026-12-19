import { normalizeNigeriaPhone, validateRequiredText } from "../validation.js";

const PROFILE_SELECT = "id,first_name,last_name,display_name,phone_e164,preferred_language,time_zone,created_at,updated_at";

export function createProfileService({ supabase }) {
  if (!supabase?.from || !supabase?.auth?.getUser) {
    throw new TypeError("An authenticated Supabase client is required.");
  }

  async function verifiedUser() {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    if (!data?.user?.id) throw new Error("Sign in to continue.");
    return data.user;
  }

  async function currentProfile() {
    const user = await verifiedUser();
    const { data, error } = await supabase.from("profiles")
      .select(PROFILE_SELECT)
      .eq("id", user.id)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async function updateProfile(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("Profile details are invalid.");
    }
    const user = await verifiedUser();

    function optionalName(value, label) {
      if (value === undefined || value === null || value === "") return null;
      const result = validateRequiredText(value, label, 80);
      if (!result.valid) throw new TypeError(result.error);
      return result.value;
    }

    const firstName = optionalName(input.first_name, "First name");
    const lastName = optionalName(input.last_name, "Last name");
    const displayName = validateRequiredText(input.display_name, "Display name", 120);
    if (!displayName.valid) throw new TypeError(displayName.error);

    const phoneInput = typeof input.phone_e164 === "string" ? input.phone_e164.trim() : "";
    const phone = phoneInput ? normalizeNigeriaPhone(phoneInput) : null;
    if (phoneInput && !phone) throw new TypeError("Enter a valid Nigerian phone number.");

    const preferredLanguage = typeof input.preferred_language === "string"
      ? input.preferred_language.trim()
      : "en";
    if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(preferredLanguage)) {
      throw new TypeError("Choose a valid language code.");
    }

    const timeZone = typeof input.time_zone === "string" ? input.time_zone.trim() : "Africa/Lagos";
    try {
      new Intl.DateTimeFormat("en", { timeZone });
    } catch {
      throw new TypeError("Choose a valid time zone.");
    }

    // Explicit allow-list: never forward arbitrary browser fields to the database.
    const changes = {
      first_name: firstName,
      last_name: lastName,
      display_name: displayName.value,
      phone_e164: phone,
      preferred_language: preferredLanguage,
      time_zone: timeZone,
    };
    const { data, error } = await supabase.from("profiles")
      .update(changes)
      .eq("id", user.id)
      .select(PROFILE_SELECT)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Your profile could not be updated. Refresh and try again.");
    return data;
  }

  return Object.freeze({ currentProfile, updateProfile });
}
