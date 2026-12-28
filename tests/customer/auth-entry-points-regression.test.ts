function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

async function read(path: string) {
  return await Deno.readTextFile(new URL(path, import.meta.url));
}

Deno.test("login page exposes independent password, Google and passkey sign-in methods", async () => {
  const html = await read("../../auth/login.html");
  assertIncludes(html, 'data-auth-form="login"', "email/password login form");
  assertIncludes(html, 'type="submit">Sign in</button>', "independent password login button");
  assertIncludes(html, 'data-google-auth', "Google sign-in button");
  assertIncludes(html, 'data-passkey-signin', "passkey sign-in button");
  assertIncludes(html, 'href="/auth/signup.html"', "signup route");
});

Deno.test("signup page exposes email registration and independent Google signup", async () => {
  const html = await read("../../auth/signup.html");
  assertIncludes(html, 'data-auth-form="signup"', "email signup form");
  assertIncludes(html, 'type="submit">Create account</button>', "independent email signup button");
  assertIncludes(html, 'data-google-auth', "Google signup button");
  assertIncludes(html, 'href="/auth/login.html"', "existing account login route");
});

Deno.test("auth service uses Supabase Google OAuth PKCE callback and native passkey methods", async () => {
  const auth = await read("../../js/auth.js");
  const client = await read("../../js/supabase.js");
  assertIncludes(auth, 'provider: "google"', "Google OAuth provider");
  assertIncludes(auth, 'redirectTo: callback.href', "same-origin OAuth callback");
  assertIncludes(auth, 'auth.signInWithPasskey()', "native passkey authentication ceremony");
  assertIncludes(auth, 'auth.registerPasskey()', "native passkey registration ceremony");
  assertIncludes(client, 'flowType: "pkce"', "PKCE session flow");
  assertIncludes(client, 'experimental: { passkey: true }', "passkey API opt-in for supported SDK versions");
});

Deno.test("authentication UI wires independent Google and passkey actions and checks successful sessions", async () => {
  const ui = await read("../../js/auth-ui.js");
  assertIncludes(ui, 'querySelector("[data-google-auth]")', "Google control binding");
  assertIncludes(ui, 'googleButton.addEventListener("click"', "Google action handler");
  assertIncludes(ui, 'passkeyButton.addEventListener("click"', "passkey action handler");
  assertIncludes(ui, 'if (!data?.session)', "reject empty passkey response");
  assertIncludes(ui, 'signInWithPassword({ email:', "password login remains independent");
});

Deno.test("authenticated profile exposes passkey enrollment", async () => {
  const [html, ui] = await Promise.all([
    read("../../customer/account/profile.html"),
    read("../../js/profile-ui.js"),
  ]);
  assertIncludes(html, 'data-passkey-register', "passkey registration control");
  assertIncludes(ui, 'registerPasskey()', "authenticated passkey enrollment action");
});
