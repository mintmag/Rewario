-- Rewario: merchant-side fulfilment for recipient Rewario Credits voucher redemptions.
-- This is distinct from paid sender-attached product collection and supplier procurement.
BEGIN;

CREATE TABLE IF NOT EXISTS public.merchant_gift_credit_redemption_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_redemption_order_id UUID NOT NULL UNIQUE
    REFERENCES public.gift_redemption_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES public.marketplace_merchant_stores(id) ON DELETE RESTRICT,
  listing_id UUID NOT NULL REFERENCES public.marketplace_merchant_product_listings(id) ON DELETE RESTRICT,
  product_id UUID NOT NULL REFERENCES public.marketplace_products(id) ON DELETE RESTRICT,
  variant_id UUID REFERENCES public.marketplace_product_variants(id) ON DELETE RESTRICT,
  recipient_city_id UUID NOT NULL REFERENCES public.cities(id) ON DELETE RESTRICT,
  product_name_snapshot TEXT NOT NULL,
  listing_reference_snapshot TEXT NOT NULL,
  store_name_snapshot TEXT NOT NULL,
  store_address_snapshot TEXT NOT NULL,
  currency_code CHAR(3) NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL DEFAULT 'awaiting_merchant_confirmation'
    CHECK (status IN ('awaiting_merchant_confirmation','confirmed','ready_for_collection','collected','declined','cancelled')),
  merchant_response_note TEXT,
  collection_pass_hash TEXT CHECK (collection_pass_hash IS NULL OR collection_pass_hash ~ '^[a-f0-9]{64}$'),
  collection_pass_expires_at TIMESTAMPTZ,
  collection_pass_used_at TIMESTAMPTZ,
  ready_for_collection_at TIMESTAMPTZ,
  collected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((collection_pass_hash IS NULL AND collection_pass_expires_at IS NULL)
      OR (collection_pass_hash IS NOT NULL AND collection_pass_expires_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS merchant_gift_credit_redemption_merchant_status_idx
  ON public.merchant_gift_credit_redemption_orders(merchant_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS merchant_gift_credit_redemption_store_status_idx
  ON public.merchant_gift_credit_redemption_orders(store_id,status,created_at DESC);

DROP TRIGGER IF EXISTS merchant_gift_credit_redemption_updated_at
  ON public.merchant_gift_credit_redemption_orders;
CREATE TRIGGER merchant_gift_credit_redemption_updated_at
  BEFORE UPDATE ON public.merchant_gift_credit_redemption_orders
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

ALTER TABLE public.merchant_gift_credit_redemption_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.merchant_gift_credit_redemption_orders FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.merchant_gift_credit_redemption_orders TO service_role;

COMMENT ON TABLE public.merchant_gift_credit_redemption_orders IS
'Merchant-scoped collection workflow for recipient-initiated Rewario Credits redemptions. Does not expose a gift balance or sender credentials to merchants. Separate from sender-paid digital product collection and supplier procurement.';

UPDATE public.gift_redemption_options
SET is_enabled=TRUE,
    fulfillment_mode='manual',
    details_schema=jsonb_build_object(
      'required',jsonb_build_array('offer_reference','merchant_listing_id','merchant_store_id','recipient_city_id'),
      'fulfilment_mode','collection'
    ),
    updated_at=clock_timestamp()
WHERE option_code='merchant_voucher_ng';

-- Atomically reserve gift value and bind the reservation to a current merchant listing.
CREATE OR REPLACE FUNCTION public.create_merchant_gift_credit_redemption_atomic(
  p_gift_id UUID,
  p_access_token_hash TEXT,
  p_listing_id UUID,
  p_recipient_city_id UUID,
  p_amount_minor BIGINT,
  p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_gift public.digital_gifts%ROWTYPE;
  v_session public.gift_access_sessions%ROWTYPE;
  v_existing public.gift_redemption_orders%ROWTYPE;
  v_account public.gift_value_accounts%ROWTYPE;
  v_listing public.marketplace_merchant_product_listings%ROWTYPE;
  v_store public.marketplace_merchant_stores%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_product public.marketplace_products%ROWTYPE;
  v_city UUID:=p_recipient_city_id;
  v_option public.gift_redemption_options%ROWTYPE;
  v_reserved JSONB;
  v_redemption_id UUID;
  v_order public.merchant_gift_credit_redemption_orders%ROWTYPE;
  v_details JSONB;
BEGIN
  IF p_gift_id IS NULL OR p_listing_id IS NULL
     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}$'
     OR p_amount_minor IS NULL OR p_amount_minor <= 0
     OR p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) NOT BETWEEN 16 AND 200
  THEN RAISE EXCEPTION 'Merchant gift redemption request is invalid.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_gift FROM public.digital_gifts WHERE id=p_gift_id FOR UPDATE;
  IF NOT FOUND OR v_gift.status NOT IN ('opened','partially_redeemed')
     OR (v_gift.expires_at IS NOT NULL AND v_gift.expires_at<=clock_timestamp())
  THEN RAISE EXCEPTION 'Gift is unavailable for redemption.' USING ERRCODE='55000'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.digital_gift_compositions c
    WHERE c.gift_id=p_gift_id AND c.route='rewario_credits' AND c.credits_value_minor IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This gift is not a Rewario Credits gift.' USING ERRCODE='55000';
  END IF;
  IF v_city IS NULL OR NOT EXISTS(SELECT 1 FROM public.cities city JOIN public.states state ON state.id=city.state_id WHERE city.id=v_city AND city.is_active=TRUE AND state.is_active=TRUE AND state.country_id=v_gift.country_id) THEN
    RAISE EXCEPTION 'Choose an active city for merchant collection.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_session FROM public.gift_access_sessions
  WHERE gift_id=p_gift_id AND access_token_hash=p_access_token_hash
    AND session_scope='redemption' AND session_status='active'
    AND expires_at>clock_timestamp() AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption authorization session is invalid or expired.' USING ERRCODE='42501'; END IF;

  -- Replays return the existing merchant order even if the listing has since gone unavailable.
  SELECT * INTO v_existing FROM public.gift_redemption_orders
  WHERE idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.gift_id<>p_gift_id OR v_existing.option_code_snapshot<>'merchant_voucher_ng'
       OR v_existing.amount_minor<>p_amount_minor
       OR v_existing.details->>'merchant_listing_id'<>p_listing_id::TEXT
       OR v_existing.details->>'recipient_city_id'<>v_city::TEXT
    THEN RAISE EXCEPTION 'Redemption idempotency key belongs to a different request.' USING ERRCODE='23505'; END IF;
    SELECT * INTO v_order FROM public.merchant_gift_credit_redemption_orders
    WHERE gift_redemption_order_id=v_existing.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'The existing merchant redemption order is incomplete.' USING ERRCODE='23505'; END IF;
    SELECT * INTO v_account FROM public.gift_value_accounts WHERE gift_id=p_gift_id;
    RETURN jsonb_build_object(
      'merchant_order_id',v_order.id,'redemption_order_id',v_existing.id,'status',v_order.status,
      'amount_minor',v_order.amount_minor::TEXT,'currency_code',v_order.currency_code,
      'product_name',v_order.product_name_snapshot,'store_name',v_order.store_name_snapshot,
      'available_value_minor',(v_account.balance_minor-v_account.reserved_balance_minor)::TEXT,
      'replayed',TRUE
    );
  END IF;

  SELECT * INTO v_listing
  FROM public.marketplace_merchant_product_listings l
  WHERE l.id=p_listing_id FOR SHARE;
  IF NOT FOUND OR v_listing.listing_status<>'published'
     OR NOT v_listing.gift_order_supported
     OR v_listing.availability_status<>'available'
     OR NOT ('collection'=ANY(v_listing.fulfilment_modes))
     OR v_listing.valid_until IS NULL OR v_listing.valid_until<=clock_timestamp()
     OR v_listing.price_checked_at IS NULL OR v_listing.price_checked_at<clock_timestamp()-INTERVAL '15 minutes'
     OR v_listing.availability_checked_at IS NULL OR v_listing.availability_checked_at<clock_timestamp()-INTERVAL '15 minutes'
     OR v_listing.retail_price_minor<>p_amount_minor
     OR v_listing.currency_code<>'NGN' OR v_listing.currency_code<>v_gift.currency_code
  THEN RAISE EXCEPTION 'The selected merchant product is no longer available at the quoted price.' USING ERRCODE='55000'; END IF;

  SELECT * INTO v_store FROM public.marketplace_merchant_stores s
  WHERE s.id=v_listing.store_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The selected merchant store is unavailable.' USING ERRCODE='55000'; END IF;
  SELECT * INTO v_merchant FROM public.marketplace_merchants m
  WHERE m.id=v_store.merchant_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The selected merchant account is unavailable.' USING ERRCODE='55000'; END IF;
  SELECT * INTO v_product FROM public.marketplace_products p
  WHERE p.id=v_listing.product_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The selected Rewario product is unavailable.' USING ERRCODE='55000'; END IF;

  IF v_store.store_status<>'active' OR v_store.city_id<>v_city
     OR NOT EXISTS (SELECT 1 FROM public.cities city JOIN public.states state ON state.id=city.state_id WHERE city.id=v_city AND city.is_active=TRUE AND state.is_active=TRUE AND state.country_id=v_gift.country_id)
     OR v_merchant.merchant_status<>'active'
     OR v_merchant.verification_status<>'verified'
     OR v_merchant.agreement_status<>'signed'
     OR v_product.product_status<>'published'
     OR NOT v_product.is_marketplace_eligible
     OR NOT v_product.is_gift_eligible
  THEN RAISE EXCEPTION 'The merchant, store or product is not eligible for this recipient.' USING ERRCODE='55000'; END IF;

  SELECT * INTO v_option FROM public.gift_redemption_options
  WHERE option_code='merchant_voucher_ng' AND is_enabled=TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Merchant Credits redemption is not currently enabled.' USING ERRCODE='55000'; END IF;

  v_details:=jsonb_build_object(
    'offer_reference',v_listing.listing_reference,
    'merchant_listing_id',v_listing.id,
    'merchant_store_id',v_store.id,
    'recipient_city_id',v_city
  );
  v_reserved:=public.reserve_gift_redemption_order(
    p_gift_id,p_access_token_hash,v_option.id,p_amount_minor,v_details,p_idempotency_key,v_session.recipient_user_id
  );
  v_redemption_id:=(v_reserved->>'order_id')::UUID;

  INSERT INTO public.merchant_gift_credit_redemption_orders(
    gift_redemption_order_id,merchant_id,store_id,listing_id,product_id,variant_id,
    recipient_city_id,product_name_snapshot,listing_reference_snapshot,store_name_snapshot,
    store_address_snapshot,currency_code,amount_minor,status
  ) VALUES (
    v_redemption_id,v_merchant.id,v_store.id,v_listing.id,v_product.id,v_listing.variant_id,
    v_city,v_product.product_name,v_listing.listing_reference,v_store.store_name,
    v_store.address_line_1,v_gift.currency_code,p_amount_minor,'awaiting_merchant_confirmation'
  ) ON CONFLICT(gift_redemption_order_id) DO NOTHING;

  SELECT * INTO v_order FROM public.merchant_gift_credit_redemption_orders
  WHERE gift_redemption_order_id=v_redemption_id;
  IF NOT FOUND OR v_order.merchant_id<>v_merchant.id OR v_order.listing_id<>v_listing.id
  THEN RAISE EXCEPTION 'A conflicting merchant redemption order exists.' USING ERRCODE='23505'; END IF;

  RETURN jsonb_build_object(
    'merchant_order_id',v_order.id,
    'redemption_order_id',v_redemption_id,
    'status',v_order.status,
    'amount_minor',v_order.amount_minor::TEXT,
    'currency_code',v_order.currency_code,
    'product_name',v_order.product_name_snapshot,
    'store_name',v_order.store_name_snapshot,
    'available_value_minor',v_reserved->>'available_value_minor',
    'replayed',COALESCE((v_reserved->>'replayed')::BOOLEAN,FALSE)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_merchant_gift_credit_redemption_atomic(UUID,TEXT,UUID,UUID,BIGINT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_merchant_gift_credit_redemption_atomic(UUID,TEXT,UUID,UUID,BIGINT,TEXT)
  TO service_role;

-- Merchant actions are tenant-checked again inside the database. A debit is posted only
-- after a one-time collection pass is verified and the recipient's item is collected.
CREATE OR REPLACE FUNCTION public.merchant_transition_gift_credit_redemption_atomic(
  p_order_id UUID,
  p_merchant_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_member public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_order public.merchant_gift_credit_redemption_orders%ROWTYPE;
  v_redemption public.gift_redemption_orders%ROWTYPE;
  v_result JSONB;
BEGIN
  IF p_order_id IS NULL OR p_merchant_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND length(p_note)>500)
  THEN RAISE EXCEPTION 'Merchant redemption action is invalid.' USING ERRCODE='22023'; END IF;

  SELECT * INTO v_member FROM public.marketplace_merchant_memberships
  WHERE merchant_id=p_merchant_id AND user_id=p_actor_user_id AND membership_status='active'
  FOR SHARE;
  SELECT * INTO v_merchant FROM public.marketplace_merchants WHERE id=p_merchant_id FOR SHARE;
  IF NOT FOUND OR v_member.id IS NULL OR v_merchant.merchant_status<>'active'
     OR v_merchant.verification_status<>'verified' OR v_merchant.agreement_status<>'signed'
     OR v_member.member_role NOT IN ('merchant_owner','merchant_admin','store_manager')
  THEN RAISE EXCEPTION 'Merchant membership does not permit this action.' USING ERRCODE='42501'; END IF;

  SELECT * INTO v_order FROM public.merchant_gift_credit_redemption_orders
  WHERE id=p_order_id AND merchant_id=p_merchant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Merchant redemption order was not found.' USING ERRCODE='P0002'; END IF;

  SELECT * INTO v_redemption FROM public.gift_redemption_orders
  WHERE id=v_order.gift_redemption_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Gift redemption reservation was not found.' USING ERRCODE='P0002'; END IF;

  IF p_action='accept' AND v_order.status='awaiting_merchant_confirmation' THEN
    UPDATE public.merchant_gift_credit_redemption_orders SET status='confirmed',merchant_response_note=NULL
    WHERE id=v_order.id RETURNING * INTO v_order;
  ELSIF p_action='decline' AND v_order.status='awaiting_merchant_confirmation' THEN
    IF length(btrim(COALESCE(p_note,'')))<5 THEN
      RAISE EXCEPTION 'A clear decline reason is required.' USING ERRCODE='22023';
    END IF;
    PERFORM public.release_gift_redemption_order(v_redemption.id,'cancelled',p_note);
    UPDATE public.merchant_gift_credit_redemption_orders SET status='declined',merchant_response_note=p_note
    WHERE id=v_order.id RETURNING * INTO v_order;
  ELSIF p_action='mark_ready' AND v_order.status='confirmed' THEN
    UPDATE public.merchant_gift_credit_redemption_orders
    SET status='ready_for_collection',ready_for_collection_at=clock_timestamp()
    WHERE id=v_order.id RETURNING * INTO v_order;
  ELSIF p_action='collect' AND v_order.status='ready_for_collection' THEN
    IF p_collection_pass_hash IS NULL OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
       OR v_order.collection_pass_hash IS DISTINCT FROM p_collection_pass_hash
       OR v_order.collection_pass_expires_at IS NULL
       OR v_order.collection_pass_expires_at<=clock_timestamp()
       OR v_order.collection_pass_used_at IS NOT NULL
    THEN RAISE EXCEPTION 'Recipient collection pass is invalid or expired.' USING ERRCODE='22023'; END IF;
    v_result:=public.fulfill_gift_redemption_order(v_redemption.id,'merchant-credits-collection:'||v_order.id::TEXT);
    UPDATE public.merchant_gift_credit_redemption_orders
    SET status='collected',collected_at=clock_timestamp(),collection_pass_used_at=clock_timestamp()
    WHERE id=v_order.id RETURNING * INTO v_order;
  ELSE
    RAISE EXCEPTION 'Merchant redemption order cannot move to that status.' USING ERRCODE='55000';
  END IF;

  INSERT INTO public.gift_events(
    gift_id,event_type,actor_type,actor_user_id,event_visibility,event_source,description,metadata
  ) VALUES (
    v_redemption.gift_id,'gift_redemption_merchant_updated','merchant',p_actor_user_id,
    'sender_and_recipient','merchant_portal',
    'An authorised merchant updated a Rewario Credits redemption order.',
    jsonb_build_object('merchant_order_id',v_order.id,'redemption_order_id',v_redemption.id,
      'merchant_id',p_merchant_id,'action',p_action,'status',v_order.status)
  );

  RETURN jsonb_build_object('merchant_order_id',v_order.id,'redemption_order_id',v_redemption.id,
    'status',v_order.status,'amount_minor',v_order.amount_minor::TEXT,
    'currency_code',v_order.currency_code,'fulfilled',v_order.status='collected');
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_gift_credit_redemption_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_gift_credit_redemption_atomic(UUID,UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;


CREATE OR REPLACE FUNCTION public.issue_merchant_gift_credit_collection_pass_atomic(
  p_order_id UUID,
  p_gift_id UUID,
  p_access_token_hash TEXT,
  p_collection_pass_hash TEXT,
  p_expires_at TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_order public.merchant_gift_credit_redemption_orders%ROWTYPE;
  v_session public.gift_access_sessions%ROWTYPE;
BEGIN
  IF p_order_id IS NULL OR p_gift_id IS NULL
     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}$'
     OR p_collection_pass_hash IS NULL OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
     OR p_expires_at IS NULL OR p_expires_at<=clock_timestamp()
     OR p_expires_at>clock_timestamp()+INTERVAL '10 minutes'
  THEN RAISE EXCEPTION 'Collection pass request is invalid.' USING ERRCODE='22023'; END IF;

  SELECT o.* INTO v_order
  FROM public.merchant_gift_credit_redemption_orders o
  JOIN public.gift_redemption_orders r ON r.id=o.gift_redemption_order_id
  WHERE o.id=p_order_id AND r.gift_id=p_gift_id
  FOR UPDATE OF o;
  IF NOT FOUND OR v_order.status<>'ready_for_collection'
  THEN RAISE EXCEPTION 'This redemption is not ready for collection.' USING ERRCODE='55000'; END IF;

  SELECT * INTO v_session FROM public.gift_access_sessions s
  WHERE s.gift_id=p_gift_id AND s.access_token_hash=p_access_token_hash
    AND s.session_scope='redemption' AND s.session_status='active'
    AND s.expires_at>clock_timestamp() AND s.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption session is invalid or expired.' USING ERRCODE='42501'; END IF;

  UPDATE public.merchant_gift_credit_redemption_orders
  SET collection_pass_hash=p_collection_pass_hash,
      collection_pass_expires_at=p_expires_at,
      collection_pass_used_at=NULL
  WHERE id=p_order_id;

  INSERT INTO public.gift_events(
    gift_id,event_type,actor_type,actor_user_id,event_visibility,event_source,description,metadata
  ) VALUES (
    p_gift_id,'gift_redemption_collection_pass_issued','recipient',v_session.recipient_user_id,
    'internal','edge_function',
    'A short-lived merchant collection pass was issued to the verified recipient.',
    jsonb_build_object('merchant_order_id',p_order_id,'expires_at',p_expires_at)
  );
  RETURN jsonb_build_object('order_id',p_order_id,'expires_at',p_expires_at);
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_merchant_gift_credit_collection_pass_atomic(UUID,UUID,TEXT,TEXT,TIMESTAMPTZ)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.issue_merchant_gift_credit_collection_pass_atomic(UUID,UUID,TEXT,TEXT,TIMESTAMPTZ)
  TO service_role;

COMMIT;
