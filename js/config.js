import { runtimeConfig } from "./runtime-config.js";

function decodeLegacyJwtPayload(token) {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    return JSON.parse(globalThis.atob(padded));
  } catch { return null; }
}

export function validateRuntimeConfig(input) {
  if (!input || typeof input !== "object") throw new TypeError("Rewario runtime configuration is missing.");
  const rawUrl = typeof input.supabaseUrl === "string" ? input.supabaseUrl.trim() : "";
  const key = typeof input.supabasePublishableKey === "string" ? input.supabasePublishableKey.trim() : "";
  if (!rawUrl || !key) throw new Error("Rewario is not connected yet. Add the Supabase project URL and publishable key to js/runtime-config.js.");

  let parsed;
  try { parsed = new URL(rawUrl); } catch { throw new TypeError("The Supabase project URL is invalid."); }
  const localHost = ["localhost", "127.0.0.1"].includes(parsed.hostname);
  if ((parsed.protocol !== "https:" && !(localHost && parsed.protocol === "http:")) ||
      parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") {
    throw new TypeError("The Supabase project URL must be an HTTPS project origin.");
  }
  if (/^sb_secret_/i.test(key) || /service_role/i.test(key)) {
    throw new TypeError("A Supabase secret or service-role key cannot be used in browser code.");
  }
  if (!key.startsWith("sb_publishable_")) {
    const claims = decodeLegacyJwtPayload(key);
    if (!claims || claims.role !== "anon") {
      throw new TypeError("Use a Supabase publishable key or a legacy anon key. Privileged keys are forbidden.");
    }
  }
  return Object.freeze({ supabaseUrl: parsed.origin, supabasePublishableKey: key });
}

let cachedConfig;
export function getRuntimeConfig() {
  if (!cachedConfig) cachedConfig = validateRuntimeConfig(globalThis.REWARIO_RUNTIME_CONFIG ?? runtimeConfig);
  return cachedConfig;
}
