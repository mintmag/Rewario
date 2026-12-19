import { getCurrentAuthenticatedUser, watchForSignOut } from "./session-guard.js";

Deno.test("session identity comes from Supabase getUser", async () => {
  const user = { id: "verified-user", email: "customer@example.com" };
  const result = await getCurrentAuthenticatedUser({
    auth: { getUser: async () => ({ data: { user }, error: null }) },
  });
  if (result !== user) throw new Error("Verified user was not returned.");
});

Deno.test("missing and invalid sessions are handled without trusting browser input", async () => {
  const missing = await getCurrentAuthenticatedUser({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  });
  if (missing !== null) throw new Error("Missing session was treated as authenticated.");
  let rejected = false;
  try {
    await getCurrentAuthenticatedUser({
      auth: { getUser: async () => ({ data: { user: null }, error: new Error("auth failure") }) },
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("Auth verification failure was ignored.");
});

Deno.test("sign-out watcher ignores empty initial sessions and reacts to SIGNED_OUT", () => {
  let listener;
  let calls = 0;
  let unsubscribed = false;
  const stop = watchForSignOut({
    auth: {
      onAuthStateChange(callback) {
        listener = callback;
        return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } };
      },
    },
  }, () => calls++);
  listener("INITIAL_SESSION", null);
  listener("TOKEN_REFRESHED", null);
  if (calls !== 0) throw new Error("A non-sign-out event caused a redirect.");
  listener("SIGNED_OUT", null);
  if (calls !== 1) throw new Error("Explicit sign-out was not detected.");
  stop();
  if (!unsubscribed) throw new Error("Session subscription was not cleaned up.");
});
