/**
 * Rewario customer authentication service.
 * Authorization decisions must use verified server-side roles/RLS,
 * never user-editable user_metadata.
 */
import { getSupabaseClient } from "./supabase.js";

function requireText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(label + " is required.");
  return value.trim();
}

export async function signUp({ email, password, displayName, returnTo }) {
  const safeEmail = requireText(email, "Email").toLowerCase();
  const safePassword = requireText(password, "Password");
  const metadata = {};
  if (typeof displayName === "string" && displayName.trim()) metadata.display_name = displayName.trim().slice(0, 80);
  const callback = new URL("/auth/callback.html", globalThis.location.origin);
  if (returnTo === "/merchant/" || returnTo === "/supplier/") {
    callback.searchParams.set("returnTo", returnTo);
  }
  return getSupabaseClient().auth.signUp({
    email: safeEmail,
    password: safePassword,
    options: {
      emailRedirectTo: callback.href,
      ...(Object.keys(metadata).length ? { data: metadata } : {}),
    },
  });
}

export async function signInWithPassword({ email, password }) {
  return getSupabaseClient().auth.signInWithPassword({
    email: requireText(email, "Email").toLowerCase(),
    password: requireText(password, "Password"),
  });
}

export async function signInWithPasskey() {
  return getSupabaseClient().auth.signInWithPasskey();
}

export async function registerPasskey() {
  return getSupabaseClient().auth.registerPasskey();
}

export async function signOut() {
  return getSupabaseClient().auth.signOut({ scope: "local" });
}

export async function getVerifiedUser() {
  const { data, error } = await getSupabaseClient().auth.getUser();
  if (error) throw error;
  return data.user ?? null;
}

export async function requestPasswordReset(email, redirectTo) {
  const safeEmail = requireText(email, "Email").toLowerCase();
  const target = new URL(redirectTo || "/auth/reset-password.html", globalThis.location.origin);
  if (target && target.origin !== globalThis.location.origin) {
    throw new TypeError("Password reset must return to this Rewario website.");
  }
  return getSupabaseClient().auth.resetPasswordForEmail(safeEmail, { redirectTo: target.href });
}

export async function updatePassword(password) {
  return getSupabaseClient().auth.updateUser({ password: requireText(password, "New password") });
}

export function onAuthStateChange(callback) {
  if (typeof callback !== "function") throw new TypeError("An auth state callback is required.");
  const { data } = getSupabaseClient().auth.onAuthStateChange(callback);
  return data.subscription;
}
