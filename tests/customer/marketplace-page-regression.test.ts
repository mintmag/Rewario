function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("customer marketplace provides catalogue search, product detail and regional merchant discovery", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/marketplace/index.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/customer-marketplace.js", import.meta.url));
  const service = await Deno.readTextFile(new URL("../../js/services/marketplace.service.js", import.meta.url));
  assertIncludes(html, 'id="marketplace-search"', "catalogue search");
  assertIncludes(html, 'id="marketplace-categories"', "category filters");
  assertIncludes(html, 'id="marketplace-product-dialog"', "product detail dialog");
  assertIncludes(script, "listMarketplaceCatalogue", "catalogue service");
  assertIncludes(script, "listMarketplaceProductStores", "regional merchant lookup");
  assertIncludes(script, "Choose the recipient's state and city", "recipient location prompt");
  assertIncludes(service, "/functions/v1/list-marketplace-product-stores", "merchant availability endpoint");
});

Deno.test("marketplace exposes verified retail merchants but never private procurement suppliers", async () => {
  const catalogue = await Deno.readTextFile(new URL("../../supabase/functions/list-marketplace-catalogue/index.ts", import.meta.url));
  const stores = await Deno.readTextFile(new URL("../../supabase/functions/list-marketplace-product-stores/index.ts", import.meta.url));
  assertIncludes(catalogue, "customer-safe marketplace catalogue", "safe catalogue projection");
  assertIncludes(stores, '.eq("verification_status", "verified")', "verified merchant filter");
  assertIncludes(stores, '.eq("agreement_status", "signed")', "signed merchant agreement filter");
  assertIncludes(stores, "price_checked_at", "price freshness");
  assertIncludes(stores, "availability_checked_at", "availability freshness");
  if (/from\(["']supplier_|supplier_offers|supplier_purchase_orders/i.test(catalogue + stores)) {
    throw new Error("Private supplier procurement tables must not be queried by the customer marketplace.");
  }
});

Deno.test("marketplace discovery does not reserve stock or claim to place an order", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/marketplace/index.html", import.meta.url));
  const script = await Deno.readTextFile(new URL("../../js/customer-marketplace.js", import.meta.url));
  assertIncludes(script, "does not reserve stock or place an order", "non-transactional discovery disclosure");
  if (/createMarketplaceOrder|reserveMarketplaceStock|checkoutMarketplaceProduct/.test(script)) {
    throw new Error("Marketplace browsing must not create an order or reserve stock before fulfilment is ready.");
  }
});
