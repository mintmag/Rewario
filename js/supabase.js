/**
 * Rewario browser Supabase client.
 * SDK version is pinned; only the public publishable/anon key is used.
 */
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm";
import { getRuntimeConfig } from "./config.js";

let client;
export function getSupabaseClient() {
  if (client) return client;
  const config = getRuntimeConfig();
  client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      flowType: "pkce",
      experimental: { passkey: true },
    },
    global: { headers: { "X-Client-Info": "rewario-web/0.1.0" } },
  });
  return client;
}
