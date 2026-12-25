-- REWARIO
-- MIGRATION 111: ATOMIC SURPRISE PRODUCT INVENTORY RESERVATIONS
--
-- Product stock is reserved only when a trusted server endpoint attaches
-- verified product offers to an existing unpaid Surprise order draft.
-- This migration does not activate product checkout or payment collection.
--
-- Security properties:
-- - Reservation records live in the non-exposed private schema.
-- - Only service_role may execute the SECURITY DEFINER RPCs.
-- - Supplier costs and identities never appear in RPC return values.
-- - Offer rows are locked before stock is checked, preventing overselling.
-- - Retail prices are loaded from approved database offers, never client input.
-- - Reservation expiry is explicit; expired holds do not consume stock.
-- - Order item snapshots and fulfilment identities are created in one transaction.
--
BEGIN;

CREATE TABLE IF NOT EXISTS private.surprise_inventory_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL
    REFERENCES public.surprise_orders(id) ON DELETE RESTRICT,
  order_item_id UUID NOT NULL,
  product_id UUID NOT NULL
    REFERENCES public.marketplace_products(id) ON DELETE RESTRICT,
  offer_id UUID NOT NULL
    REFERENCES public.supplier_product_offers(id) ON DELETE RESTRICT,
  supplier_id UUID NOT NULL
    REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_retail_price_minor BIGINT NOT NULL CHECK (unit_retail_price_minor > 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency_code = 'NGN'),
  reservation_status TEXT NOT NULL DEFAULT 'held'
    CHECK (reservation_status IN ('held', 'consumed', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  release_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT surprise_inventory_reservation_item_order_fk
    FOREIGN KEY (order_item_id, order_id)
    REFERENCES public.surprise_order_items(id, order_id)
    ON DELETE RESTRICT,
  CONSTRAINT surprise_inventory_reservation_order_offer_unique
    UNIQUE (order_id, offer_id),
  CONSTRAINT surprise_inventory_reservation_item_unique
    UNIQUE (order_item_id)
);

CREATE INDEX IF NOT EXISTS surprise_inventory_reservations_offer_active_idx
  ON private.surprise_inventory_reservations (offer_id, expires_at)
  WHERE reservation_status = 'held';

CREATE INDEX IF NOT EXISTS surprise_inventory_reservations_order_idx
  ON private.surprise_inventory_reservations (order_id, reservation_status);

REVOKE ALL ON private.surprise_inventory_reservations
  FROM PUBLIC, anon, authenticated, service_role;
-- No direct API role receives table privileges; the narrowly scoped RPCs
-- execute as the table owner and expose only customer-safe results.
COMMENT ON TABLE private.surprise_inventory_reservations IS
  'Private time-limited stock holds for Rewario Surprises. Active holds count against supplier stock until consumed, released or expired. Never expose this table to customers or suppliers.';

CREATE OR REPLACE FUNCTION public.reserve_surprise_product_items(
  p_order_id UUID,
  p_sender_user_id UUID,
  p_items JSONB,
  p_hold_seconds INTEGER DEFAULT 900
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.surprise_orders%ROWTYPE;
  v_offer public.supplier_product_offers%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_variant_name TEXT;
  v_item JSONB;
  v_offer_id UUID;
  v_quantity INTEGER;
  v_state_code TEXT;
  v_city_code TEXT;
  v_availability_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_expires_at TIMESTAMPTZ;
  v_reserved_quantity BIGINT;
  v_unit_price BIGINT;
  v_line_total BIGINT;
  v_subtotal NUMERIC := 0;
  v_item_id UUID;
  v_item_count INTEGER := 0;
  v_requested JSONB;
  v_existing JSONB;
  v_existing_count INTEGER;
BEGIN
  IF p_order_id IS NULL OR p_sender_user_id IS NULL THEN
    RAISE EXCEPTION 'A valid order and sender are required'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Product lines must be supplied as an array'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_items) < 1
     OR pg_catalog.jsonb_array_length(p_items) > 10 THEN
    RAISE EXCEPTION 'Select between one and ten product lines'
      USING ERRCODE = '22023';
  END IF;

  IF p_hold_seconds IS NULL OR p_hold_seconds < 60 OR p_hold_seconds > 1800 THEN
    RAISE EXCEPTION 'Reservation duration is outside the permitted range'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_items) AS e(value)
     WHERE pg_catalog.jsonb_typeof(e.value) IS DISTINCT FROM 'object'
        OR CASE WHEN pg_catalog.jsonb_typeof(e.value) = 'object'
             THEN (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(e.value)) <> 2
             ELSE TRUE
           END
        OR NOT (e.value ? 'offer_id')
        OR NOT (e.value ? 'quantity')
        OR COALESCE(e.value->>'offer_id', '') !~
          '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
        OR CASE
             WHEN COALESCE(e.value->>'quantity', '') ~ '^[1-9][0-9]{0,2}$'
             THEN (e.value->>'quantity')::INTEGER > 100
             ELSE TRUE
           END
  ) THEN
    RAISE EXCEPTION 'Product lines contain invalid fields or quantities'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(DISTINCT lower(e.value->>'offer_id'))
      FROM pg_catalog.jsonb_array_elements(p_items) AS e(value)
  ) THEN
    RAISE EXCEPTION 'A supplier offer may appear only once per order'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.*
    INTO v_order
    FROM public.surprise_orders AS o
   WHERE o.id = p_order_id
     AND o.sender_user_id = p_sender_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.order_type NOT IN ('product_only', 'product_plus_card')
     OR v_order.order_status <> 'draft'
     OR v_order.payment_status <> 'unpaid'
     OR v_order.payment_transaction_id IS NOT NULL
     OR v_order.total_amount_minor <> 0 THEN
    RAISE EXCEPTION 'This order is not an eligible unpaid product draft'
      USING ERRCODE = '55000';
  END IF;

  IF v_order.delivery_country_code <> 'NG' OR v_order.currency_code <> 'NGN' THEN
    RAISE EXCEPTION 'Product reservations are not configured for this destination'
      USING ERRCODE = '22023';
  END IF;

  SELECT st.code, ct.slug
    INTO v_state_code, v_city_code
    FROM public.countries AS co
    JOIN public.states AS st
      ON st.country_id = co.id AND st.is_active = TRUE
    JOIN public.cities AS ct
      ON ct.state_id = st.id AND ct.is_active = TRUE
   WHERE co.iso2 = 'NG'
     AND co.is_active = TRUE
     AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(st.name), '\s+', ' ', 'g')) =
         pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(v_order.delivery_state), '\s+', ' ', 'g'))
     AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(ct.name), '\s+', ' ', 'g')) =
         pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(v_order.delivery_city), '\s+', ' ', 'g'));

  IF v_state_code IS NULL OR v_city_code IS NULL THEN
    RAISE EXCEPTION 'The delivery location is not recognised'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'offer_id', lower(e.value->>'offer_id'),
      'quantity', (e.value->>'quantity')::INTEGER
    ) ORDER BY lower(e.value->>'offer_id')
  )
    INTO v_requested
    FROM pg_catalog.jsonb_array_elements(p_items) AS e(value);

  SELECT pg_catalog.count(*),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'offer_id', i.supplier_offer_id::TEXT,
             'quantity', i.quantity
           ) ORDER BY i.supplier_offer_id::TEXT
         )
    INTO v_existing_count, v_existing
    FROM public.surprise_order_items AS i
   WHERE i.order_id = p_order_id;

  IF v_existing_count > 0 THEN
    IF v_existing IS DISTINCT FROM v_requested THEN
      RAISE EXCEPTION 'This order already contains a different product selection'
        USING ERRCODE = '23505';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM private.surprise_inventory_reservations AS r
       WHERE r.order_id = p_order_id
         AND (r.reservation_status <> 'held' OR r.expires_at <= v_now)
    ) OR (
      SELECT pg_catalog.count(*)
        FROM private.surprise_inventory_reservations AS r
       WHERE r.order_id = p_order_id
         AND r.reservation_status = 'held'
         AND r.expires_at > v_now
    ) <> v_existing_count THEN
      RAISE EXCEPTION 'The previous product reservation has expired; create a new order draft'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(pg_catalog.sum(i.line_total_minor), 0)
      INTO v_subtotal
      FROM public.surprise_order_items AS i
     WHERE i.order_id = p_order_id;

    SELECT pg_catalog.min(r.expires_at)
      INTO v_expires_at
      FROM private.surprise_inventory_reservations AS r
     WHERE r.order_id = p_order_id
       AND r.reservation_status = 'held';

    RETURN pg_catalog.jsonb_build_object(
      'order_id', p_order_id,
      'item_count', v_existing_count,
      'product_subtotal_minor', v_subtotal::TEXT,
      'currency', 'NGN',
      'reservation_expires_at', v_expires_at,
      'pricing_status', 'quote_required'
    );
  END IF;

  v_expires_at := v_now + pg_catalog.make_interval(secs => p_hold_seconds);

  -- Offer row locks serialize all reservations for the same supplier offer.
  -- Sorting by offer UUID prevents multi-offer deadlocks between concurrent orders.
  FOR v_item IN
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(p_items) AS e(value)
     ORDER BY lower(e.value->>'offer_id')
  LOOP
    v_offer_id := (v_item->>'offer_id')::UUID;
    v_quantity := (v_item->>'quantity')::INTEGER;

    SELECT o.*
      INTO v_offer
      FROM public.supplier_product_offers AS o
     WHERE o.id = v_offer_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer available'
        USING ERRCODE = 'P0002';
    END IF;

    SELECT p.*
      INTO v_product
      FROM public.marketplace_products AS p
      JOIN public.marketplace_categories AS c
        ON c.id = p.category_id AND c.is_active = TRUE
     WHERE p.id = v_offer.product_id
       AND p.product_status = 'published'
       AND p.is_marketplace_eligible = TRUE
       AND p.is_gift_eligible = TRUE
     FOR SHARE OF p, c;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer published'
        USING ERRCODE = '55000';
    END IF;

    SELECT s.*
      INTO v_supplier
      FROM public.suppliers AS s
     WHERE s.id = v_offer.supplier_id
       AND s.verification_status = 'verified'
       AND s.supplier_status = 'active'
       AND s.agreement_status = 'signed'
     FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is not currently fulfilment-eligible'
        USING ERRCODE = '55000';
    END IF;

    IF v_offer.offer_status <> 'approved'
       OR v_offer.currency_code <> 'NGN'
       OR v_offer.stock_status NOT IN ('in_stock', 'low_stock')
       OR v_offer.available_quantity IS NULL
       OR v_offer.available_quantity <= 0
       OR v_offer.recommended_retail_price_minor IS NULL
       OR v_offer.recommended_retail_price_minor <= 0
       OR v_offer.minimum_order_quantity > v_quantity
       OR v_offer.last_stock_update_at IS NULL
       OR v_offer.last_stock_update_at < v_now - INTERVAL '24 hours'
       OR v_offer.last_stock_update_at > v_now + INTERVAL '5 minutes'
       OR (v_offer.valid_from IS NOT NULL AND v_offer.valid_from > v_now)
       OR (v_offer.valid_until IS NOT NULL AND v_offer.valid_until <= v_now) THEN
      RAISE EXCEPTION 'A selected product price or stock record is no longer valid'
        USING ERRCODE = '55000';
    END IF;

    SELECT a.id
      INTO v_availability_id
      FROM public.marketplace_product_availability AS a
     WHERE a.product_id = v_offer.product_id
       AND (a.offer_id IS NULL OR a.offer_id = v_offer.id)
       AND a.country_code = 'NG'
       AND a.state_code = v_state_code
       AND a.city_code = v_city_code
       AND a.availability_status IN ('available', 'limited')
       AND a.is_active = TRUE
       AND a.delivery_supported = TRUE
       AND (a.available_from IS NULL OR a.available_from <= v_now)
       AND (a.available_until IS NULL OR a.available_until > v_now)
     ORDER BY a.id
     LIMIT 1
     FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product cannot be delivered to this location'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(pg_catalog.sum(r.quantity), 0)
      INTO v_reserved_quantity
      FROM private.surprise_inventory_reservations AS r
     WHERE r.offer_id = v_offer.id
       AND r.reservation_status = 'held'
       AND r.expires_at > v_now;

    IF v_reserved_quantity + v_quantity > v_offer.available_quantity THEN
      RAISE EXCEPTION 'There is not enough confirmed stock for a selected product'
        USING ERRCODE = '55000';
    END IF;

    v_unit_price := v_offer.recommended_retail_price_minor;
    IF v_unit_price > 9007199254740991::BIGINT / v_quantity THEN
      RAISE EXCEPTION 'A selected product price exceeds the supported limit'
        USING ERRCODE = '22003';
    END IF;
    v_line_total := v_unit_price * v_quantity;
    v_subtotal := v_subtotal + v_line_total;

    IF v_subtotal > 9007199254740991 THEN
      RAISE EXCEPTION 'The product subtotal exceeds the supported limit'
        USING ERRCODE = '22003';
    END IF;

    v_variant_name := NULL;
    IF v_offer.variant_id IS NOT NULL THEN
      SELECT pv.variant_name
        INTO v_variant_name
        FROM public.marketplace_product_variants AS pv
       WHERE pv.id = v_offer.variant_id
         AND pv.product_id = v_product.id
         AND pv.is_active = TRUE
       FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'A selected product variant is no longer available'
          USING ERRCODE = '55000';
      END IF;
    END IF;

    INSERT INTO public.surprise_order_items (
      order_id,
      product_id,
      variant_id,
      supplier_offer_id,
      supplier_id,
      product_name_snapshot,
      variant_name_snapshot,
      product_description_snapshot,
      supplier_name_snapshot,
      quantity,
      unit_price_minor,
      line_total_minor,
      currency_code
    )
    VALUES (
      p_order_id,
      v_product.id,
      v_offer.variant_id,
      v_offer.id,
      v_supplier.id,
      v_product.product_name,
      v_variant_name,
      v_product.short_description,
      COALESCE(NULLIF(v_supplier.trading_name, ''), v_supplier.legal_business_name),
      v_quantity,
      v_unit_price,
      v_line_total,
      'NGN'
    )
    RETURNING id INTO v_item_id;

    INSERT INTO private.surprise_inventory_reservations (
      order_id,
      order_item_id,
      product_id,
      offer_id,
      supplier_id,
      quantity,
      unit_retail_price_minor,
      currency_code,
      reservation_status,
      expires_at
    )
    VALUES (
      p_order_id,
      v_item_id,
      v_product.id,
      v_offer.id,
      v_supplier.id,
      v_quantity,
      v_unit_price,
      'NGN',
      'held',
      v_expires_at
    );

    v_item_count := v_item_count + 1;
  END LOOP;

  UPDATE public.surprise_orders
     SET product_subtotal_minor = v_subtotal::BIGINT,
         pricing_snapshot = pg_catalog.jsonb_build_object(
           'status', 'quote_required',
           'service', 'rewario_surprises',
           'currency_code', 'NGN',
           'product_subtotal_minor', v_subtotal::TEXT,
           'reservation_expires_at', v_expires_at,
           'note', 'Trusted full-order pricing must be completed before payment.'
         )
   WHERE id = p_order_id
     AND sender_user_id = p_sender_user_id;

  RETURN pg_catalog.jsonb_build_object(
    'order_id', p_order_id,
    'item_count', v_item_count,
    'product_subtotal_minor', v_subtotal::TEXT,
    'currency', 'NGN',
    'reservation_expires_at', v_expires_at,
    'pricing_status', 'quote_required'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)
  TO service_role;


CREATE OR REPLACE FUNCTION public.consume_surprise_inventory_reservations(
  p_order_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.surprise_orders%ROWTYPE;
  v_reservation RECORD;
  v_new_quantity BIGINT;
  v_count INTEGER := 0;
  v_total INTEGER;
  v_consumed INTEGER;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'A valid Surprise order is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.*
    INTO v_order
    FROM public.surprise_orders AS o
   WHERE o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.payment_status <> 'paid'
     OR v_order.paid_at IS NULL
     OR v_order.payment_transaction_id IS NULL
     OR v_order.order_status NOT IN ('paid', 'stock_confirmed', 'procurement_required', 'procurement') THEN
    RAISE EXCEPTION 'Verified payment is required before committing product stock'
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (WHERE r.reservation_status = 'consumed')
    INTO v_total, v_consumed
    FROM private.surprise_inventory_reservations AS r
   WHERE r.order_id = p_order_id;

  IF v_total = 0 THEN
    RAISE EXCEPTION 'No product inventory reservations exist for this order'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_consumed = v_total THEN
    RETURN v_total;
  END IF;

  IF v_consumed <> 0 THEN
    RAISE EXCEPTION 'Product reservation state is inconsistent; manual reconciliation is required'
      USING ERRCODE = '55000';
  END IF;

  FOR v_reservation IN
    SELECT r.id, r.offer_id, r.quantity, r.reservation_status, r.expires_at
      FROM private.surprise_inventory_reservations AS r
     WHERE r.order_id = p_order_id
     ORDER BY r.offer_id
     FOR UPDATE
  LOOP
    IF v_reservation.reservation_status <> 'held'
       OR v_reservation.expires_at <= v_now THEN
      RAISE EXCEPTION 'A product reservation expired before payment commitment; manual payment reconciliation is required'
        USING ERRCODE = '55000';
    END IF;

    UPDATE public.supplier_product_offers AS o
       SET available_quantity = o.available_quantity - v_reservation.quantity,
           stock_status = CASE
             WHEN o.available_quantity - v_reservation.quantity = 0 THEN 'out_of_stock'
             ELSE o.stock_status
           END,
           last_stock_update_at = v_now,
           updated_at = v_now
     WHERE o.id = v_reservation.offer_id
       AND o.available_quantity IS NOT NULL
       AND o.available_quantity >= v_reservation.quantity
    RETURNING o.available_quantity INTO v_new_quantity;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Supplier stock changed before payment commitment; manual payment reconciliation is required'
        USING ERRCODE = '55000';
    END IF;

    UPDATE private.surprise_inventory_reservations
       SET reservation_status = 'consumed',
           consumed_at = v_now
     WHERE id = v_reservation.id
       AND reservation_status = 'held';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Inventory reservation changed during payment commitment'
        USING ERRCODE = '55000';
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_surprise_inventory_reservations(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_surprise_inventory_reservations(UUID)
  TO service_role;

CREATE OR REPLACE FUNCTION public.expire_surprise_inventory_reservations(
  p_batch_size INTEGER DEFAULT 500
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5000 THEN
    RAISE EXCEPTION 'Invalid expiry batch size' USING ERRCODE = '22023';
  END IF;

  WITH expired AS (
    SELECT r.id
      FROM private.surprise_inventory_reservations AS r
     WHERE r.reservation_status = 'held'
       AND r.expires_at <= pg_catalog.clock_timestamp()
     ORDER BY r.expires_at
     FOR UPDATE SKIP LOCKED
     LIMIT p_batch_size
  )
  UPDATE private.surprise_inventory_reservations AS r
     SET reservation_status = 'expired',
         released_at = pg_catalog.clock_timestamp(),
         release_reason = 'hold_expired'
    FROM expired
   WHERE r.id = expired.id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.expire_surprise_inventory_reservations(INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_surprise_inventory_reservations(INTEGER)
  TO service_role;

CREATE OR REPLACE FUNCTION public.release_surprise_inventory_reservations(
  p_order_id UUID,
  p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.surprise_orders%ROWTYPE;
  v_count INTEGER;
BEGIN
  IF p_order_id IS NULL OR p_reason IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 3
     OR pg_catalog.length(p_reason) > 200 THEN
    RAISE EXCEPTION 'A valid order and release reason are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.*
    INTO v_order
    FROM public.surprise_orders AS o
   WHERE o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.payment_status = 'paid'
     OR v_order.order_status NOT IN ('draft', 'cancelled', 'payment_failed') THEN
    RAISE EXCEPTION 'Stock for a paid or active fulfilment order cannot be released'
      USING ERRCODE = '55000';
  END IF;

  UPDATE private.surprise_inventory_reservations
     SET reservation_status = 'released',
         released_at = pg_catalog.clock_timestamp(),
         release_reason = pg_catalog.left(pg_catalog.btrim(p_reason), 200)
   WHERE order_id = p_order_id
     AND reservation_status = 'held';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.release_surprise_inventory_reservations(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_surprise_inventory_reservations(UUID, TEXT)
  TO service_role;

COMMENT ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER) IS
  'Service-role-only atomic product reservation for an existing unpaid Surprise product draft. Revalidates product, supplier, stock, price and exact delivery location under row locks. Never accepts client prices or returns supplier details.';

COMMIT;

             THEN (e.value->>'quantity')::INTEGER > 100
             ELSE TRUE
           END
  ) THEN
    RAISE EXCEPTION 'Product lines contain invalid fields or quantities'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(DISTINCT lower(e.value->>'offer_id'))
      FROM pg_catalog.jsonb_array_elements(p_items) AS e(value)
  ) THEN
    RAISE EXCEPTION 'A supplier offer may appear only once per order'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.*
    INTO v_order
    FROM public.surprise_orders AS o
   WHERE o.id = p_order_id
     AND o.sender_user_id = p_sender_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_order.order_type NOT IN ('product_only', 'product_plus_card')
     OR v_order.order_status <> 'draft'
     OR v_order.payment_status <> 'unpaid'
     OR v_order.payment_transaction_id IS NOT NULL
     OR v_order.total_amount_minor <> 0 THEN
    RAISE EXCEPTION 'This order is not an eligible unpaid product draft'
      USING ERRCODE = '55000';
  END IF;

  IF v_order.delivery_country_code <> 'NG' OR v_order.currency_code <> 'NGN' THEN
    RAISE EXCEPTION 'Product reservations are not configured for this destination'
      USING ERRCODE = '22023';
  END IF;

  SELECT st.code, ct.slug
    INTO v_state_code, v_city_code
    FROM public.countries AS co
    JOIN public.states AS st
      ON st.country_id = co.id AND st.is_active = TRUE
    JOIN public.cities AS ct
      ON ct.state_id = st.id AND ct.is_active = TRUE
   WHERE co.iso2 = 'NG'
     AND co.is_active = TRUE
     AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(st.name), '\s+', ' ', 'g')) =
         pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(v_order.delivery_state), '\s+', ' ', 'g'))
     AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(ct.name), '\s+', ' ', 'g')) =
         pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(v_order.delivery_city), '\s+', ' ', 'g'));

  IF v_state_code IS NULL OR v_city_code IS NULL THEN
    RAISE EXCEPTION 'The delivery location is not recognised'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'offer_id', lower(e.value->>'offer_id'),
      'quantity', (e.value->>'quantity')::INTEGER
    ) ORDER BY lower(e.value->>'offer_id')
  )
    INTO v_requested
    FROM pg_catalog.jsonb_array_elements(p_items) AS e(value);

  SELECT pg_catalog.count(*),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'offer_id', i.supplier_offer_id::TEXT,
             'quantity', i.quantity
           ) ORDER BY i.supplier_offer_id::TEXT
         )
    INTO v_existing_count, v_existing
    FROM public.surprise_order_items AS i
   WHERE i.order_id = p_order_id;

  IF v_existing_count > 0 THEN
    IF v_existing IS DISTINCT FROM v_requested THEN
      RAISE EXCEPTION 'This order already contains a different product selection'
        USING ERRCODE = '23505';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM private.surprise_inventory_reservations AS r
       WHERE r.order_id = p_order_id
         AND (r.reservation_status <> 'held' OR r.expires_at <= v_now)
    ) OR (
      SELECT pg_catalog.count(*)
        FROM private.surprise_inventory_reservations AS r
       WHERE r.order_id = p_order_id
         AND r.reservation_status = 'held'
         AND r.expires_at > v_now
    ) <> v_existing_count THEN
      RAISE EXCEPTION 'The previous product reservation has expired; create a new order draft'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(pg_catalog.sum(i.line_total_minor), 0)
      INTO v_subtotal
      FROM public.surprise_order_items AS i
     WHERE i.order_id = p_order_id;

    SELECT pg_catalog.min(r.expires_at)
      INTO v_expires_at
      FROM private.surprise_inventory_reservations AS r
     WHERE r.order_id = p_order_id
       AND r.reservation_status = 'held';

    RETURN pg_catalog.jsonb_build_object(
      'order_id', p_order_id,
      'item_count', v_existing_count,
      'product_subtotal_minor', v_subtotal::TEXT,
      'currency', 'NGN',
      'reservation_expires_at', v_expires_at,
      'pricing_status', 'quote_required'
    );
  END IF;

  v_expires_at := v_now + pg_catalog.make_interval(secs => p_hold_seconds);

  -- Offer row locks serialize all reservations for the same supplier offer.
  -- Sorting by offer UUID prevents multi-offer deadlocks between concurrent orders.
  FOR v_item IN
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(p_items) AS e(value)
     ORDER BY lower(e.value->>'offer_id')
  LOOP
    v_offer_id := (v_item->>'offer_id')::UUID;
    v_quantity := (v_item->>'quantity')::INTEGER;

    SELECT o.*
      INTO v_offer
      FROM public.supplier_product_offers AS o
     WHERE o.id = v_offer_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer available'
        USING ERRCODE = 'P0002';
    END IF;

    SELECT p.*
      INTO v_product
      FROM public.marketplace_products AS p
      JOIN public.marketplace_categories AS c
        ON c.id = p.category_id AND c.is_active = TRUE
     WHERE p.id = v_offer.product_id
       AND p.product_status = 'published'
       AND p.is_marketplace_eligible = TRUE
       AND p.is_gift_eligible = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer published'
        USING ERRCODE = '55000';
    END IF;

    SELECT s.*
      INTO v_supplier
      FROM public.suppliers AS s
     WHERE s.id = v_offer.supplier_id
       AND s.verification_status = 'verified'
       AND s.supplier_status = 'active'
       AND s.agreement_status = 'signed';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is not currently fulfilment-eligible'
        USING ERRCODE = '55000';
    END IF;

    IF v_offer.offer_status <> 'approved'
       OR v_offer.currency_code <> 'NGN'
       OR v_offer.stock_status NOT IN ('in_stock', 'low_stock')
       OR v_offer.available_quantity IS NULL
       OR v_offer.available_quantity <= 0
       OR v_offer.recommended_retail_price_minor IS NULL
       OR v_offer.recommended_retail_price_minor <= 0
       OR v_offer.minimum_order_quantity > v_quantity
       OR v_offer.last_stock_update_at IS NULL
       OR v_offer.last_stock_update_at < v_now - INTERVAL '24 hours'
       OR v_offer.last_stock_update_at > v_now + INTERVAL '5 minutes'
       OR (v_offer.valid_from IS NOT NULL AND v_offer.valid_from > v_now)
       OR (v_offer.valid_until IS NOT NULL AND v_offer.valid_until <= v_now) THEN
      RAISE EXCEPTION 'A selected product price or stock record is no longer valid'
        USING ERRCODE = '55000';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM public.marketplace_product_availability AS a
       WHERE a.product_id = v_offer.product_id
         AND (a.offer_id IS NULL OR a.offer_id = v_offer.id)
         AND a.country_code = 'NG'
         AND a.state_code = v_state_code
         AND a.city_code = v_city_code
         AND a.availability_status IN ('available', 'limited')
         AND a.is_active = TRUE
         AND a.delivery_supported = TRUE
         AND (a.available_from IS NULL OR a.available_from <= v_now)
         AND (a.available_until IS NULL OR a.available_until > v_now)
    ) THEN
      RAISE EXCEPTION 'A selected product cannot be delivered to this location'
        USING ERRCODE = '55000';
    END IF;

    SELECT COALESCE(pg_catalog.sum(r.quantity), 0)
      INTO v_reserved_quantity
      FROM private.surprise_inventory_reservations AS r
     WHERE r.offer_id = v_offer.id
       AND r.reservation_status = 'held'
       AND r.expires_at > v_now;

    IF v_reserved_quantity + v_quantity > v_offer.available_quantity THEN
      RAISE EXCEPTION 'There is not enough confirmed stock for a selected product'
        USING ERRCODE = '55000';
    END IF;

    v_unit_price := v_offer.recommended_retail_price_minor;
    IF v_unit_price > 9007199254740991::BIGINT / v_quantity THEN
      RAISE EXCEPTION 'A selected product price exceeds the supported limit'
        USING ERRCODE = '22003';
    END IF;
    v_line_total := v_unit_price * v_quantity;
    v_subtotal := v_subtotal + v_line_total;

    IF v_subtotal > 9007199254740991 THEN
      RAISE EXCEPTION 'The product subtotal exceeds the supported limit'
        USING ERRCODE = '22003';
    END IF;

    v_variant_name := NULL;
    IF v_offer.variant_id IS NOT NULL THEN
      SELECT pv.variant_name
        INTO v_variant_name
        FROM public.marketplace_product_variants AS pv
       WHERE pv.id = v_offer.variant_id
         AND pv.product_id = v_product.id
         AND pv.is_active = TRUE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'A selected product variant is no longer available'
          USING ERRCODE = '55000';
      END IF;
    END IF;

    INSERT INTO public.surprise_order_items (
      order_id,
      product_id,
      variant_id,
      supplier_offer_id,
      supplier_id,
      product_name_snapshot,
      variant_name_snapshot,
      product_description_snapshot,
      supplier_name_snapshot,
      quantity,
      unit_price_minor,
      line_total_minor,
      currency_code
    )
    VALUES (
      p_order_id,
      v_product.id,
      v_offer.variant_id,
      v_offer.id,
      v_supplier.id,
      v_product.product_name,
      v_variant_name,
      v_product.short_description,
      COALESCE(NULLIF(v_supplier.trading_name, ''), v_supplier.legal_business_name),
      v_quantity,
      v_unit_price,
      v_line_total,
      'NGN'
    )
    RETURNING id INTO v_item_id;

    INSERT INTO private.surprise_inventory_reservations (
      order_id,
      order_item_id,
      product_id,
      offer_id,
      supplier_id,
      quantity,
      unit_retail_price_minor,
      currency_code,
      reservation_status,
      expires_at
    )
    VALUES (
      p_order_id,
      v_item_id,
      v_product.id,
      v_offer.id,
      v_supplier.id,
      v_quantity,
      v_unit_price,
      'NGN',
      'held',
      v_expires_at
    );

    v_item_count := v_item_count + 1;
  END LOOP;

  UPDATE public.surprise_orders
     SET product_subtotal_minor = v_subtotal::BIGINT,
         pricing_snapshot = pg_catalog.jsonb_build_object(
           'status', 'quote_required',
           'service', 'rewario_surprises',
           'currency_code', 'NGN',
           'product_subtotal_minor', v_subtotal::TEXT,
           'reservation_expires_at', v_expires_at,
           'note', 'Trusted full-order pricing must be completed before payment.'
         )
   WHERE id = p_order_id
     AND sender_user_id = p_sender_user_id;

  RETURN pg_catalog.jsonb_build_object(
    'order_id', p_order_id,
    'item_count', v_item_count,
    'product_subtotal_minor', v_subtotal::TEXT,
    'currency', 'NGN',
    'reservation_expires_at', v_expires_at,
    'pricing_status', 'quote_required'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER)
  TO service_role;

CREATE OR REPLACE FUNCTION public.expire_surprise_inventory_reservations(
  p_batch_size INTEGER DEFAULT 500
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5000 THEN
    RAISE EXCEPTION 'Invalid expiry batch size' USING ERRCODE = '22023';
  END IF;

  WITH expired AS (
    SELECT r.id
      FROM private.surprise_inventory_reservations AS r
     WHERE r.reservation_status = 'held'
       AND r.expires_at <= pg_catalog.clock_timestamp()
     ORDER BY r.expires_at
     FOR UPDATE SKIP LOCKED
     LIMIT p_batch_size
  )
  UPDATE private.surprise_inventory_reservations AS r
     SET reservation_status = 'expired',
         released_at = pg_catalog.clock_timestamp(),
         release_reason = 'hold_expired'
    FROM expired
   WHERE r.id = expired.id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.expire_surprise_inventory_reservations(INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_surprise_inventory_reservations(INTEGER)
  TO service_role;

CREATE OR REPLACE FUNCTION public.release_surprise_inventory_reservations(
  p_order_id UUID,
  p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.surprise_orders%ROWTYPE;
  v_count INTEGER;
BEGIN
  IF p_order_id IS NULL OR p_reason IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_reason)) < 3
     OR pg_catalog.length(p_reason) > 200 THEN
    RAISE EXCEPTION 'A valid order and release reason are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.*
    INTO v_order
    FROM public.surprise_orders AS o
   WHERE o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_order.payment_status = 'paid'
     OR v_order.order_status NOT IN ('draft', 'cancelled', 'payment_failed') THEN
    RAISE EXCEPTION 'Stock for a paid or active fulfilment order cannot be released'
      USING ERRCODE = '55000';
  END IF;

  UPDATE private.surprise_inventory_reservations
     SET reservation_status = 'released',
         released_at = pg_catalog.clock_timestamp(),
         release_reason = pg_catalog.left(pg_catalog.btrim(p_reason), 200)
   WHERE order_id = p_order_id
     AND reservation_status = 'held';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.release_surprise_inventory_reservations(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_surprise_inventory_reservations(UUID, TEXT)
  TO service_role;

COMMENT ON FUNCTION public.reserve_surprise_product_items(UUID, UUID, JSONB, INTEGER) IS
  'Service-role-only atomic product reservation for an existing unpaid Surprise product draft. Revalidates product, supplier, stock, price and exact delivery location under row locks. Never accepts client prices or returns supplier details.';

COMMIT;
