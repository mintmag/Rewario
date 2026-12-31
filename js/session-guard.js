/**
 * Rewario browser session lifecycle helpers.
 * Authentication identity is verified by Supabase Auth; this module never
 * treats cached browser metadata or user-editable profile fields as identity.
 */
export async function getCurrentAuthenticatedUser(supabase) {
  if (!supabase?.auth?.getUser) throw new TypeError("An authenticated Supabase client is required.");
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  return data?.user?.id ? data.user : null;
}

export function watchForSignOut(supabase, onSignedOut) {
  if (!supabase?.auth?.onAuthStateChange || typeof onSignedOut !== "function") {
    throw new TypeError("A Supabase client and sign-out callback are required.");
  }
  const { data } = supabase.auth.onAuthStateChange((event) => {
    // Do not redirect on INITIAL_SESSION with a temporarily empty session.
    // Supabase emits SIGNED_OUT for an explicit local/global sign-out.
    if (event === "SIGNED_OUT") onSignedOut();
  });
  return () => data?.subscription?.unsubscribe?.();
}
