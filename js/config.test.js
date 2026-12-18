import { validateRuntimeConfig } from "./config.js";

function assertThrows(fn, messagePart) {
  try { fn(); } catch (error) {
    if (messagePart && !String(error.message).includes(messagePart)) throw new Error("Unexpected error: " + error.message);
    return;
  }
  throw new Error("Expected the configuration to be rejected.");
}
function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}

Deno.test("runtime config accepts HTTPS and a publishable key", () => {
  const result = validateRuntimeConfig({ supabaseUrl: "https://project.supabase.co/", supabasePublishableKey: "sb_publishable_example" });
  assertEquals(result.supabaseUrl, "https://project.supabase.co");
  assertEquals(result.supabasePublishableKey, "sb_publishable_example");
});
Deno.test("runtime config accepts a legacy anon JWT", () => {
  const payload = btoa(JSON.stringify({ role: "anon" })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const token = "header." + payload + ".signature";
  assertEquals(validateRuntimeConfig({ supabaseUrl: "https://project.supabase.co", supabasePublishableKey: token }).supabasePublishableKey, token);
});
Deno.test("runtime config rejects missing values and non-HTTPS origins", () => {
  assertThrows(() => validateRuntimeConfig({}), "not connected");
  assertThrows(() => validateRuntimeConfig({ supabaseUrl: "http://project.supabase.co", supabasePublishableKey: "sb_publishable_example" }), "HTTPS");
});
Deno.test("runtime config rejects secret and service-role keys", () => {
  assertThrows(() => validateRuntimeConfig({ supabaseUrl: "https://project.supabase.co", supabasePublishableKey: "sb_secret_do_not_use" }), "secret");
  const payload = btoa(JSON.stringify({ role: "service_role" })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  assertThrows(() => validateRuntimeConfig({ supabaseUrl: "https://project.supabase.co", supabasePublishableKey: "header." + payload + ".signature" }), "anon key");
});
