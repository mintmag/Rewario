const auth = await Deno.readTextFile("js/auth.js");
const ui = await Deno.readTextFile("js/auth-ui.js");
const callback = await Deno.readTextFile("auth/callback.html");
const merchant = await Deno.readTextFile("merchant/merchant.js");
const supplier = await Deno.readTextFile("supplier/supplier.js");

Deno.test("business portal sign-in destinations are restricted to same-site portal paths", () => {
  for (const source of [auth, ui, callback]) {
    if (!source.includes('"/merchant/"') || !source.includes('"/supplier/"')) {
      throw new Error("Merchant and supplier return paths must be explicitly allowlisted.");
    }
  }
  if (ui.includes("location.replace(new URLSearchParams")) {
    throw new Error("An unvalidated URL parameter must never control navigation.");
  }
  if (!ui.includes("const resetPath") || !ui.includes("forgotLink")) throw new Error("Password recovery must preserve the requested business portal.");
  if (!ui.includes("globalThis.location.replace(destination)")) {
    throw new Error("Successful sign-in and passkey sign-in must use the validated destination.");
  }
});

Deno.test("merchant and supplier sign-in return to their requested workspace", () => {
  if (!merchant.includes("/auth/login.html?returnTo=%2Fmerchant%2F")) {
    throw new Error("Merchant sign-in must preserve the portal destination.");
  }
  if (!supplier.includes("/auth/login.html?returnTo=%2Fsupplier%2F")) {
    throw new Error("Supplier sign-in must preserve the portal destination.");
  }
  if (!auth.includes("emailRedirectTo: callback.href")) {
    throw new Error("Email confirmation must return through the validated callback.");
  }
});
