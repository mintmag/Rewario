function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}
function assertExcludes(source: string, value: string, label: string) {
  if (source.includes(value)) throw new Error(label + ": must not contain " + value);
}

Deno.test("airtime and data customer checkout reaches the authenticated idempotent purchase endpoint", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/vtu.service.js", import.meta.url));
  const html = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  assertIncludes(page, "purchaseVtu({", "customer purchase action");
  assertIncludes(page, 'serviceType: "airtime"', "airtime checkout payload");
  assertIncludes(page, 'serviceType: "data"', "data checkout payload");
  assertIncludes(page, "Pay with Rewario Credit", "explicit customer confirmation");
  assertIncludes(service, 'functions.invoke("vtu-purchase"', "server-side purchase endpoint");
  assertIncludes(service, '"Idempotency-Key": idempotencyKey', "stable idempotency header");
  assertIncludes(service, "amount_minor: amountMinor", "minor-unit amount contract");
  assertIncludes(html, "Secure Rewario Credit checkout", "customer checkout explanation");
  assertExcludes(html, "Preview mode — purchases are not enabled", "preview-only purchase block");
  assertExcludes(page, "Purchases remain disabled", "preview-only purchase message");
});

Deno.test("a purchase retry reuses the original idempotency key and never creates a second client key", async () => {
  const page = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  assertIncludes(page, "const idempotencyKey = crypto.randomUUID();", "one key per reviewed purchase");
  assertIncludes(page, "amountMinor: selected.amountMinor, productCode: selected.code, idempotencyKey", "data retry key reuse");
  assertIncludes(page, "amountMinor: Math.round(naira * 100), idempotencyKey", "airtime retry key reuse");
  assertExcludes(page, "const idempotencyKey = crypto.randomUUID();\n      const result = await purchaseVtu", "key regeneration inside retry callback");
});

// This regression file runs with the shared customer integration suite.
