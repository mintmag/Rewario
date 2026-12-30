-- Merchant product lines attached to a physical Rewario Surprises card.
-- The card remains mandatory; Rewario coordinates procurement and delivery.
BEGIN;

ALTER TABLE public.surprise_order_items
  ADD COLUMN IF NOT EXISTS merchant_listing_id UUID
  REFERENCES public.marketplace_merchant_product_listings(id)
  ON DELETE RESTRICT;

ALTER TABLE public.surprise_order_items
  ADD CONSTRAINT surprise_order_item_merchant_source_exclusive
  CHECK (
    merchant_listing_id IS NULL
    OR (supplier_offer_id IS NULL AND supplier_id IS NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS surprise_order_items_order_merchant_listing_unique
  ON public.surprise_order_items(order_id, merchant_listing_id)
  WHERE merchant_listing_id IS NOT NULL;

ALTER TABLE public.surprise_orders
  ADD CONSTRAINT surprise_order_requires_physical_card
  CHECK (
    order_type IN ('card_only', 'product_plus_card')
    AND includes_physical_card = TRUE
  );

COMMENT ON COLUMN public.surprise_order_items.merchant_listing_id IS
'Approved merchant-partner listing selected for a physical Surprise order. Rewario coordinates collection/procurement and delivery with the physical card; this is not a recipient walk-in redemption.';

CREATE OR REPLACE FUNCTION public.add_surprise_merchant_product_to_draft(
  p_order_id UUID,
  p_sender_user_id UUID,
  p_listing_id UUID,
  p_quantity INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.surprise_orders%ROWTYPE;
  v_listing RECORD;
  v_item public.surprise_order_items%ROWTYPE;
  v_line_total BIGINT;
  v_subtotal BIGINT;
BEGIN
  IF p_order_id IS NULL OR p_sender_user_id IS NULL OR p_listing_id IS NULL
     OR p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 10 THEN
    RAISE EXCEPTION 'A valid Surprise order, merchant listing and quantity are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
    FROM public.surprise_orders
   WHERE id = p_order_id
     AND sender_user_id = p_sender_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_order.order_status <> 'draft'
     OR v_order.payment_status <> 'unpaid'
     OR v_order.includes_physical_card IS DISTINCT FROM TRUE
     OR v_order.order_type NOT IN ('card_only', 'product_plus_card') THEN
    RAISE EXCEPTION 'Only an unpaid physical-card Surprise draft can accept an attached product.'
      USING ERRCODE = '55000';
  END IF;

  SELECT
    listing.id AS listing_id,
    listing.product_id,
    listing.variant_id,
    listing.store_id,
    listing.retail_price_minor,
    listing.currency_code,
    listing.availability_status,
    listing.fulfilment_modes,
    listing.gift_order_supported,
    listing.price_checked_at,
    listing.availability_checked_at,
    listing.valid_until,
    product.product_name,
    product.short_description,
    product.product_type,
    product.is_gift_eligible,
    store.store_name,
    store_state.name AS store_state_name,
    merchant.id AS merchant_id,
    merchant.public_display_name AS merchant_name
  INTO v_listing
  FROM public.marketplace_merchant_product_listings AS listing
  JOIN public.marketplace_products AS product
    ON product.id = listing.product_id
  JOIN public.marketplace_merchant_stores AS store
    ON store.id = listing.store_id
  JOIN public.cities AS store_city
    ON store_city.id = store.city_id
  JOIN public.states AS store_state
    ON store_state.id = store_city.state_id
  JOIN public.marketplace_merchants AS merchant
    ON merchant.id = store.merchant_id
  WHERE listing.id = p_listing_id
    AND listing.listing_status = 'published'
    AND listing.currency_code = 'NGN'
    AND listing.availability_status IN ('available', 'limited', 'preorder', 'made_to_order')
    AND listing.gift_order_supported = TRUE
    AND listing.fulfilment_modes && ARRAY['collection', 'delivery']::TEXT[]
    AND listing.retail_price_minor > 0
    AND listing.price_checked_at >= pg_catalog.now() - INTERVAL '24 hours'
    AND listing.availability_checked_at >= pg_catalog.now() - INTERVAL '24 hours'
    AND (listing.valid_until IS NULL OR listing.valid_until > pg_catalog.now())
    AND product.product_status = 'published'
    AND product.is_marketplace_eligible = TRUE
    AND product.is_gift_eligible = TRUE
    AND product.product_type = 'physical'
    AND store.store_status = 'active'
    AND pg_catalog.lower(pg_catalog.btrim(store_state.name)) = pg_catalog.lower(pg_catalog.btrim(v_order.delivery_state))
    AND merchant.merchant_status = 'active'
    AND merchant.verification_status = 'verified'
    AND merchant.agreement_status = 'signed'
  FOR SHARE OF listing, product, store, merchant;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This merchant product is no longer eligible for a Rewario Surprise order. Refresh the marketplace and choose another item.'
      USING ERRCODE = '55000';
  END IF;

  v_line_total := v_listing.retail_price_minor * p_quantity;
  IF v_line_total > 9007199254740991 THEN
    RAISE EXCEPTION 'The selected product total exceeds the supported order amount.'
      USING ERRCODE = '22003';
  END IF;

  SELECT * INTO v_item
    FROM public.surprise_order_items
   WHERE order_id = p_order_id
     AND merchant_listing_id = p_listing_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_item.quantity <> p_quantity
       OR v_item.unit_price_minor <> v_listing.retail_price_minor
       OR v_item.line_total_minor <> v_line_total THEN
      RAISE EXCEPTION 'This product is already attached with different order details. Remove it and add it again.'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    INSERT INTO public.surprise_order_items (
      order_id, product_id, variant_id, merchant_listing_id,
      product_name_snapshot, product_description_snapshot,
      supplier_name_snapshot, quantity, unit_price_minor,
      line_total_minor, currency_code, item_personalisation,
      item_fulfilment_notes
    )
    VALUES (
      p_order_id, v_listing.product_id, v_listing.variant_id, v_listing.listing_id,
      v_listing.product_name, v_listing.short_description,
      v_listing.merchant_name, p_quantity, v_listing.retail_price_minor,
      v_line_total, 'NGN',
      pg_catalog.jsonb_build_object(
        'source_type', 'approved_merchant_partner',
        'merchant_id', v_listing.merchant_id,
        'merchant_name', v_listing.merchant_name,
        'store_id', v_listing.store_id,
        'store_name', v_listing.store_name,
        'partner_state', v_listing.store_state_name,
        'listing_id', v_listing.listing_id,
        'fulfilment_route', 'rewario_collect_and_deliver'
      ),
      'Rewario coordinates collection/procurement from the approved merchant partner and delivery to the Surprise recipient.'
    )
    RETURNING * INTO v_item;
  END IF;

  SELECT COALESCE(pg_catalog.sum(line_total_minor), 0)::BIGINT
    INTO v_subtotal
    FROM public.surprise_order_items
   WHERE order_id = p_order_id;

  UPDATE public.surprise_orders
     SET order_type = 'product_plus_card',
         includes_physical_card = TRUE,
         product_subtotal_minor = v_subtotal,
         pricing_snapshot = pg_catalog.jsonb_build_object(
           'status', 'not_yet_calculated',
           'currency_code', 'NGN',
           'product_subtotal_minor', v_subtotal::TEXT,
           'note', 'A current trusted quote must be calculated before payment.'
         ),
         updated_at = pg_catalog.now()
   WHERE id = p_order_id;

  RETURN pg_catalog.jsonb_build_object(
    'order_item_id', v_item.id,
    'product_id', v_item.product_id,
    'listing_id', v_listing.listing_id,
    'product_name', v_listing.product_name,
    'merchant_name', v_listing.merchant_name,
    'quantity', v_item.quantity,
    'unit_price_minor', v_item.unit_price_minor::TEXT,
    'line_total_minor', v_item.line_total_minor::TEXT,
    'product_subtotal_minor', v_subtotal::TEXT,
    'currency_code', 'NGN',
    'order_type', 'product_plus_card',
    'fulfilment_route', 'rewario_collect_and_deliver'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.add_surprise_merchant_product_to_draft(UUID, UUID, UUID, INTEGER)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_surprise_merchant_product_to_draft(UUID, UUID, UUID, INTEGER)
TO service_role;

COMMENT ON FUNCTION public.add_surprise_merchant_product_to_draft(UUID, UUID, UUID, INTEGER) IS
'Attaches one currently eligible, freshly priced approved merchant-partner physical product to an unpaid physical-card Surprise draft. Rewario coordinates procurement/collection and delivery; no customer walk-in redemption is created.';

COMMIT;
