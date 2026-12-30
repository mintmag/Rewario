Deno.test("Surprises product order draft is server-priced, inventory-reserved and release-gated", async () => {
  const endpointPath = new URL("../../supabase/functions/create-surprise-product-order/index.ts", import.meta.url);
  const parserPath = new URL("../../supabase/functions/_shared/surprise-product-order.ts", import.meta.url);
  const endpoint = await Deno.readTextFile(endpointPath);
  const parser = await Deno.readTextFile(parserPath);

  const featureGate = endpoint.indexOf('Deno.env.get("REWARIO_SURPRISE_PRODUCT_ORDERS_ENABLED")');
  const orderInsert = endpoint.indexOf('.from("surprise_orders").insert');
  const reservation = endpoint.indexOf('serviceClient.rpc("reserve_surprise_product_items"');
  if (featureGate < 0 || orderInsert < 0 || reservation < 0 || featureGate > orderInsert) {
    throw new Error("Product order creation must remain release-gated before order or stock creation.");
  }

  for (const fragment of [
    "get_service_launch_status",
    "requireRateLimit",
    "beginIdempotentOperation",
    "get_surprise_offer_reservable_stock",
    "reserve_surprise_product_items",
    "product_subtotal_minor",
    '"quote_required"',
  ]) {
    if (!endpoint.includes(fragment)) throw new Error(`Product order endpoint is missing safeguard: ${fragment}`);
  }

  for (const fragment of ["product_id", "quantity", "product_lines", "product_plus_card", "card_message"]) {
    if (!parser.includes(fragment)) throw new Error(`Product order parser is missing ${fragment}.`);
  }
  if (parser.includes('"product_only"')) {
    throw new Error("Physical Surprises must reject product-only orders because the card is mandatory.");
  }
  if (parser.includes("preferred_delivery_date")) {
    throw new Error("Physical Surprise delivery timing must be system-calculated, not sender-selected.");
  }
  for (const forbidden of ["supplier_id", "supplier_offer_id", "unit_price_minor", "total_amount_minor", "payment_status"]) {
    if (parser.includes(forbidden)) throw new Error(`Client parser must not accept ${forbidden}.`);
  }

  const publicOrder = endpoint.slice(endpoint.indexOf("interface PublicOrder"), endpoint.indexOf("function requireIdempotencyKey"));
  for (const privateField of ["supplier_id", "supplier_offer_id", "supplier_name", "offer_id"]) {
    if (publicOrder.includes(privateField)) throw new Error(`Public order response must not expose ${privateField}.`);
  }
  if (endpoint.includes("create-payment") || endpoint.includes("createPaystackAdapter") || endpoint.includes("createFlutterwaveAdapter")) {
    throw new Error("Draft endpoint must not initiate payments before trusted full-order quoting is released.");
  }
});
