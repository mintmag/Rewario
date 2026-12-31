import { getSupabaseClient } from "../supabase.js";
import { getRuntimeConfig } from "../config.js";

function requirePublicClient() {
  const config = getRuntimeConfig();
  if (!config.supabasePublishableKey) {
    const error = new Error("Location information is temporarily unavailable.");
    error.code = "LOCATION_SERVICE_NOT_CONFIGURED";
    throw error;
  }
  return getSupabaseClient();
}

export async function listActiveCountries() {
  const { data, error } = await requirePublicClient().from("countries")
    .select("id,iso2,name,phone_calling_code,currency_code,currency_symbol,default_timezone")
    .eq("is_active", true).order("name");
  if (error) throw new Error("Countries could not be loaded.");
  return data || [];
}

export async function listActiveStates(countryIso2 = "NG") {
  if (typeof countryIso2 !== "string" || !/^[A-Z]{2}$/.test(countryIso2)) {
    throw new TypeError("Choose a valid country.");
  }
  const client = requirePublicClient();
  const { data: country, error: countryError } = await client.from("countries")
    .select("id").eq("iso2", countryIso2).eq("is_active", true).maybeSingle();
  if (countryError || !country) throw new Error("The selected country is not available.");
  const { data, error } = await client.from("states")
    .select("id,code,name").eq("country_id", country.id).eq("is_active", true).order("name");
  if (error) throw new Error("States could not be loaded.");
  return data || [];
}

export async function listActiveCities(stateId) {
  if (typeof stateId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stateId)) {
    throw new TypeError("Choose a valid state.");
  }
  const { data, error } = await requirePublicClient().from("cities")
    .select("id,name,slug,postal_code,timezone").eq("state_id", stateId)
    .eq("is_active", true).order("name");
  if (error) throw new Error("Cities could not be loaded.");
  return data || [];
}
