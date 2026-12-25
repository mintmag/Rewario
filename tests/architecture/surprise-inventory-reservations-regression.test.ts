const migrationPath = new URL("../../supabase/migrations/20261225184003_atomic_surprise_product_inventory_reservations.sql", import.meta.url);

Deno.test("Surprises inventory reservations remain private and server-controlled", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  if (!sql.includes("CREATE TABLE IF NOT EXISTS private.surprise_inventory_reservations")) {
    throw new Error("Private inventory reservation table is missing.");
  }
  if (!sql.includes("FROM PUBLIC, anon, authenticated, service_role")) {
    throw new Error("Private reservation table is not revoked from all API roles.");
  }
  if (!sql.includes("TO service_role;")) throw new Error("Service-role-only grants are missing.");
  if (!sql.includes("SET search_path = ''")) throw new Error("SECURITY DEFINER search_path is not pinned.");
  if (!sql.includes("REVOKE ALL ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)")) {
    throw new Error("Reservation RPC does not revoke default public execution.");
  }
  if (!sql.includes("GRANT EXECUTE ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)\n  TO service_role")) {
    throw new Error("Reservation RPC is not restricted to service_role.");
  }
});

Deno.test("Surprises reservation revalidates ownership, order state, supplier, stock, price and delivery", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const required = [
    "o.sender_user_id = p_sender_user_id",
    "v_order.order_status <> 'draft'",
    "v_order.payment_status <> 'unpaid'",
    "v_order.total_amount_minor <> 0",
    "FOR UPDATE;",
    "s.verification_status = 'verified'",
    "s.supplier_status = 'active'",
    "s.agreement_status = 'signed'",
    "v_offer.offer_status <> 'approved'",
    "v_offer.recommended_retail_price_minor",
    "v_offer.last_stock_update_at < v_now - INTERVAL '24 hours'",
    "a.offer_id IS NULL OR a.offer_id = v_offer.id",
    "a.delivery_supported = TRUE",
    "a.gift_order_supported = TRUE",
    "p.product_type = 'physical'",
    "p.requires_delivery = TRUE",
    "v_reserved_quantity + v_quantity > v_offer.available_quantity",
  ];
  for (const fragment of required) {
    if (!sql.includes(fragment)) throw new Error(`Missing reservation safeguard: ${fragment}`);
  }
});

Deno.test("Surprises reservation accepts offer IDs and quantities, never client prices or supplier IDs", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.reserve_surprise_product_items(");
  const end = sql.indexOf("$function$;", start);
  const body = sql.slice(start, end);
  for (const key of ["'offer_id'", "'quantity'"]) {
    if (!body.includes(key)) throw new Error(`Expected minimal product input key ${key}.`);
  }
  for (const forbidden of ["'unit_price_minor'", "'line_total_minor'", "'supplier_id'", "'supplier_price_minor'"]) {
    if (body.includes(forbidden)) throw new Error(`Client-controlled or private input key found: ${forbidden}`);
  }
  if (!body.includes("v_offer.recommended_retail_price_minor")) {
    throw new Error("Retail price is not loaded from the approved supplier offer.");
  }
  if (!body.includes("supplier_name_snapshot")) {
    throw new Error("Private fulfilment snapshot is missing.");
  }
  const returned = body.slice(body.lastIndexOf("RETURN pg_catalog.jsonb_build_object"));
  for (const privateKey of ["supplier_id", "supplier_name", "offer_id", "supplier_price"]) {
    if (returned.includes(privateKey)) throw new Error(`Private supplier data exposed in reservation response: ${privateKey}`);
  }
});

Deno.test("Surprises reservations are bounded, idempotent, expiring and cannot authorize payment", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const required = [
    "p_hold_seconds < 60 OR p_hold_seconds > 1800",
    "UNIQUE (order_id, offer_id)",
    "UNIQUE (order_item_id)",
    "v_existing IS DISTINCT FROM v_requested",
    "reservation_status = 'held'",
    "reservation_status = 'expired'",
    "release_reason = 'hold_expired'",
    "pricing_status', 'quote_required'",
    "Trusted full-order pricing must be completed before payment.",
  ];
  for (const fragment of required) {
    if (!sql.includes(fragment)) throw new Error(`Missing reservation lifecycle safeguard: ${fragment}`);
  }
  if (!sql.includes("CREATE OR REPLACE FUNCTION public.expire_surprise_inventory_reservations")) {
    throw new Error("Expired reservation cleanup function is missing.");
  }
  if (!sql.includes("CREATE OR REPLACE FUNCTION public.release_surprise_inventory_reservations")) {
    throw new Error("Explicit reservation release function is missing.");
  }
});

Deno.test("Paid Surprises orders commit stock exactly once and expired holds cannot be charged as fulfilled", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.consume_surprise_inventory_reservations(");
  const end = sql.indexOf("$function$;", start);
  const body = sql.slice(start, end);
  const required = [
    "v_order.payment_status <> 'paid'",
    "v_order.paid_at IS NULL",
    "v_order.payment_transaction_id IS NULL",
    "v_reservation.expires_at <= v_now",
    "o.available_quantity - v_reservation.quantity",
    "reservation_status = 'consumed'",
    "consumed_at = v_now",
    "GRANT EXECUTE ON FUNCTION public.consume_surprise_inventory_reservations(UUID)\n  TO service_role",
  ];
  for (const fragment of required) {
    if (!sql.includes(fragment)) throw new Error(`Missing paid-stock commitment safeguard: ${fragment}`);
  }
  if (body.includes("last_stock_update_at = v_now")) {
    throw new Error("Internal stock consumption must not falsify the supplier's stock-report timestamp.");
  }
});

Deno.test("Surprises product and reservation snapshots are immutable with one-way lifecycle transitions", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const required = [
    "private.protect_surprise_order_item_snapshot()",
    "surprise_order_item_snapshot_immutable",
    "private.guard_surprise_inventory_reservation_transition()",
    "surprise_inventory_reservation_transition_guard",
    "surprise_inventory_reservation_terminal_state_valid",
    "Inventory reservation commercial snapshots are immutable",
    "Inventory reservation state transition is not permitted",
  ];
  for (const fragment of required) {
    if (!sql.includes(fragment)) throw new Error(`Missing immutable snapshot safeguard: ${fragment}`);
  }
});

Deno.test("Public Surprises catalogue reports reservable stock, not supplier stock", async () => {
  const sql = await Deno.readTextFile(migrationPath);
  const endpointPath = new URL("../../supabase/functions/list-surprise-product-addons/index.ts", import.meta.url);
  const endpoint = await Deno.readTextFile(endpointPath);
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.get_surprise_offer_reservable_stock(");
  const end = sql.indexOf("$function$;", start);
  const body = sql.slice(start, end);
  for (const fragment of [
    "r.reservation_status = 'held'",
    "r.expires_at > v_now",
    "o.available_quantity",
    "GRANT EXECUTE ON FUNCTION public.get_surprise_offer_reservable_stock(UUID[])",
  ]) {
    if (!sql.includes(fragment)) throw new Error(`Missing reserved-stock projection safeguard: ${fragment}`);
  }
  if (!endpoint.includes("get_surprise_offer_reservable_stock")) {
    throw new Error("Public product catalogue does not account for active stock reservations.");
  }
  if (!endpoint.includes("available_quantity: selected.reservableQuantity")) {
    throw new Error("Public catalogue still exposes raw supplier stock instead of reservable quantity.");
  }
  if (!endpoint.includes('.eq("gift_order_supported", true)') ||
      !endpoint.includes('.eq("product_type", "physical")')) {
    throw new Error("Public catalogue does not enforce physical gift eligibility.");
  }
  if (body.includes("supplier_id") || body.includes("supplier_name")) {
    throw new Error("Stock projection must not return supplier identity.");
  }
});
