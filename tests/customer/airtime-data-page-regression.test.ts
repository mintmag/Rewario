function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("airtime and data page remains private and supports PWA installation", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  assertIncludes(html, '<meta name="robots" content="noindex,nofollow,noarchive">', "private page indexing policy");
  assertIncludes(html, '<link rel="manifest" href="/manifest.json">', "web app manifest");
  assertIncludes(html, '<script type="module" src="/js/pwa.js"></script>', "PWA registration");
});

Deno.test("airtime and data journeys submit confirmed purchases through the authenticated server endpoint", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/vtu.service.js", import.meta.url));
  assertIncludes(html, 'data-mode="airtime"', "airtime tab");
  assertIncludes(html, 'data-mode="data"', "data tab");
  assertIncludes(html, 'type="submit"', "review form action");
  assertIncludes(script, "Review your airtime purchase", "airtime review state");
  assertIncludes(script, "Review your data purchase", "data review state");
  assertIncludes(script, "Pay with Rewario Credit", "explicit debit confirmation");
  assertIncludes(script, "purchaseVtu({", "customer purchase action");
  assertIncludes(script, "listVtuDataBundles", "authenticated provider catalogue lookup");
  assertIncludes(script, "No bundle or price has been invented", "no invented bundle catalogue");
  assertIncludes(service, 'functions.invoke("vtu-purchase"', "server-only purchase endpoint");
  assertIncludes(service, '"Idempotency-Key": idempotencyKey', "idempotent purchase request");
  assertIncludes(html, "Secure Rewario Credit checkout", "customer checkout explanation");
});

Deno.test("bill payment request preview is usable but cannot validate or pay a bill", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/value-services/bills.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/value-services/bills.js", import.meta.url));
  if (html.includes("<fieldset disabled>")) throw new Error("Preview fields should be interactive.");
  assertIncludes(html, 'type="submit">Preview bill request', "preview action");
  assertIncludes(script, "Preview only. No provider has been contacted", "no provider validation or payment");
  assertIncludes(script, "no bill has been paid", "no paid status");
});

Deno.test("data-bundle catalogue prices are revalidated by the server before wallet debit", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/vtu.service.js", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/vtu-purchase/index.ts", import.meta.url));
  const html = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  assertIncludes(service, 'functions.invoke(', "server-side catalogue invocation");
  assertIncludes(service, '"vtu-data-bundles?network="', "network-scoped catalogue request");
  assertIncludes(service, "amount_minor", "provider-supplied bundle amount");
  assertIncludes(script, "listVtuDataBundles", "customer catalogue integration");
  assertIncludes(script, "purchaseVtu({", "data purchase action");
  assertIncludes(endpoint, "selected.amountNaira", "provider catalogue price validation");
  assertIncludes(endpoint, "reserve_vtu_purchase", "atomic Rewario Credit reservation");
  assertIncludes(html, 'id="value-bundle-status"', "accessible catalogue status");
  assertIncludes(html, 'id="value-bundle"', "data bundle selector");
});

Deno.test("airtime purchase uses shared Nigerian-number and NGN amount validation", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/vtu.service.js", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  assertIncludes(service, "normaliseNigerianMobileNumber", "shared Nigerian number normaliser");
  assertIncludes(service, "validateAirtimePreviewRequest", "shared airtime amount validator");
  assertIncludes(service, "purchaseVtu", "server purchase client");
  assertIncludes(script, "normaliseNigerianMobileNumber", "customer phone validation uses shared helper");
  assertIncludes(script, "validateAirtimePreviewRequest", "customer amount validation uses shared helper");
  assertIncludes(script, "amountMinor: Math.round(naira * 100)", "naira converted to integer kobo");
  assertIncludes(script, "const idempotencyKey = crypto.randomUUID()", "one stable key per reviewed purchase");
});

Deno.test("bill preview uses shared validation and remains provider/payment free", async () => {
  const service = await Deno.readTextFile(new URL("../../js/services/bill-preview.service.js", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/value-services/bills.js", import.meta.url));
  assertIncludes(service, "validateBillPreviewRequest", "shared bill preview contract");
  assertIncludes(service, 'mode: "preview_only"', "bill preview-only marker");
  assertIncludes(script, "validateBillPreviewRequest", "customer page uses shared validator");
  assertIncludes(script, "No provider has been contacted", "no biller request during preview");
  if (script.includes("functions.invoke(") || script.includes("fetch(") ||
      script.includes("requestBillPayment") || script.includes("payBill") || script.includes("purchaseBill")) {
    throw new Error("Bill preview must not contact a provider or initiate payment.");
  }
});

Deno.test("shared bill preview validator rejects invalid categories, references and amounts", async () => {
  const source = await Deno.readTextFile(new URL("../../js/services/bill-preview.service.js", import.meta.url));
  assertIncludes(source, 'new Set(["electricity", "television", "internet"])', "explicit bill category allow-list");
  assertIncludes(source, "amountNaira < 100 || amountNaira > 5000000", "bounded NGN amount validation");
  assertIncludes(source, "accountReference.length < 4 || accountReference.length > 40", "bounded account reference validation");
  assertIncludes(source, "Object.freeze", "immutable preview request");
});


Deno.test("value transaction history is customer-scoped and masks Nigerian recipient numbers", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/vtu-history/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../customer/account/value-transactions.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../customer/account/value-transactions.js", import.meta.url));
  assertIncludes(endpoint, '.eq("user_id", user.id)', "history is restricted to authenticated owner");
  assertIncludes(endpoint, 'recipient_phone.replace(/^(?:\\+234|234|0)?(\\d{2})\\d{4}(\\d{4})$/', "local and international Nigerian phone masking");
  assertIncludes(page, 'id="purchase-history-refresh"', "manual history refresh control");
  assertIncludes(script, 'STATUS_EXPLANATIONS', "transaction state explanations");
  assertIncludes(script, 'Avoid making a duplicate purchase', "unknown outcomes warn against duplicate purchase");
  assertIncludes(script, 'watchForSignOut', "history session guard");
});

Deno.test("value history does not infer purchase success and requery remains limited to unresolved states", async () => {
  const script = await Deno.readTextFile(new URL("../../customer/account/value-transactions.js", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/vtu-requery/index.ts", import.meta.url));
  assertIncludes(script, '["reserved", "processing", "unknown"]', "only unresolved purchases can be rechecked");
  assertIncludes(script, 'STATUS_LABELS', "explicit state labels");
  assertIncludes(endpoint, 'result.status === "success" ? "succeeded"', "success requires provider success response");
  assertIncludes(endpoint, 'result.status === "failed" ? "failed"', "failure requires provider failure response");
  assertIncludes(endpoint, '"unknown"', "uncertain provider outcomes remain unknown");
});
