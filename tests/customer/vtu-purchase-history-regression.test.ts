function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("VTU purchase history is private and linked from customer account pages", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/account/value-transactions.html", import.meta.url));
  const wallet = await Deno.readTextFile(new URL("../../customer/account/wallet.html", import.meta.url));
  const services = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  assertIncludes(html, 'name="robots" content="noindex,nofollow,noarchive"', "private page indexing policy");
  assertIncludes(html, 'src="/customer/account/value-transactions.js"', "history page script");
  assertIncludes(wallet, 'href="/customer/account/value-transactions.html"', "wallet history link");
  assertIncludes(services, 'href="/customer/account/value-transactions.html"', "value services history link");
});

Deno.test("VTU history endpoint scopes every result to the verified customer", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/vtu-history/index.ts", import.meta.url));
  assertIncludes(endpoint, "requireAuthenticatedUser(request, userClient)", "verified session");
  assertIncludes(endpoint, '.eq("user_id", user.id)', "customer ownership filter");
  assertIncludes(endpoint, 'allowedMethods: ["POST"]', "restricted HTTP method");
  assertIncludes(endpoint, 'limit: 30, windowSeconds: 300', "request rate limit");
  if (endpoint.includes("provider_request_id") || endpoint.includes("provider_transaction_id")) {
    throw new Error("Customer history must not disclose provider transaction identifiers.");
  }
});

Deno.test("VTU purchase history renders transaction details without injecting HTML", async () => {
  const script = await Deno.readTextFile(new URL("../../customer/account/value-transactions.js", import.meta.url));
  assertIncludes(script, 'getSupabaseClient().functions.invoke("vtu-history"', "authenticated history request");
  assertIncludes(script, "document.createElement", "safe DOM rendering");
  assertIncludes(script, "textContent", "text-only transaction rendering");
  assertIncludes(script, "watchForSignOut", "session expiry handling");
});
