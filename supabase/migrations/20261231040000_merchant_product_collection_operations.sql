-- Merchant-side acceptance, readiness and secure collection completion.
-- Repository migration only; it is not applied to the hosted Supabase project.
BEGIN;

ALTER TABLE public.digital_gift_product_collection_orders
  ADD COLUMN IF NOT EXISTS collection_pass_hash TEXT
    CHECK (collection_pass_hash IS NULL OR collection_pass_hash ~ '^[a-f0-9]{64} IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.issue_digital_gift_collection_pass_atomic(
  p_gift_id UUID,
  p_access_token_hash TEXT,
  p_collection_pass_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_gift_id IS NULL
     OR p_access_token_hash IS NULL OR p_access_token_hash !~ '^[a-f0-9]{64}
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF p_action <> 'decline' AND NOT EXISTS (
    SELECT 1 FROM public.marketplace_merchant_stores s
    WHERE s.id = v_order.merchant_store_id
      AND s.merchant_id = v_order.merchant_id
      AND s.store_status = 'active'
  ) THEN
    RAISE EXCEPTION 'The collection store is not currently active.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      collection_pass_hash = CASE WHEN p_action = 'collect' THEN NULL ELSE collection_pass_hash END,
      collection_pass_used_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collection_pass_used_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','delivered','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;

       OR v_order.collection_pass_hash IS DISTINCT FROM p_collection_pass_hash
       OR v_order.collection_pass_used_at IS NOT NULL
       OR v_order.collection_pass_expires_at IS NULL
       OR v_order.collection_pass_expires_at <= pg_catalog.clock_timestamp()
    THEN
      RAISE EXCEPTION 'The recipient collection code is invalid or expired.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.status NOT IN ('activated','delivered','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;

     OR p_collection_pass_hash IS NULL OR p_collection_pass_hash !~ '^[a-f0-9]{64}
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      collection_pass_used_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collection_pass_used_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','delivered','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;

       OR v_order.collection_pass_hash IS DISTINCT FROM p_collection_pass_hash
       OR v_order.collection_pass_used_at IS NOT NULL
       OR v_order.collection_pass_expires_at IS NULL
       OR v_order.collection_pass_expires_at <= pg_catalog.clock_timestamp()
    THEN
      RAISE EXCEPTION 'The recipient collection code is invalid or expired.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.status NOT IN ('activated','delivered','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;

     OR p_expires_at IS NULL
     OR p_expires_at <= pg_catalog.clock_timestamp()
     OR p_expires_at > pg_catalog.clock_timestamp() + INTERVAL '10 minutes'
  THEN
    RAISE EXCEPTION 'Collection pass request is invalid.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.gift_access_sessions s
    WHERE s.gift_id = p_gift_id
      AND s.access_token_hash = p_access_token_hash
      AND s.session_scope = 'reveal'
      AND s.session_status = 'active'
      AND s.expires_at > pg_catalog.clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'A valid active gift reveal session is required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.gift_id = p_gift_id
    AND o.status = 'ready_for_collection'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This merchant product is not yet ready for collection.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET collection_pass_hash = p_collection_pass_hash,
      collection_pass_expires_at = p_expires_at,
      collection_pass_used_at = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  INSERT INTO public.gift_events(
    gift_id,event_type,actor_type,event_visibility,event_source,description,metadata
  ) VALUES (
    p_gift_id,'collection_pass_issued','recipient','sender_and_recipient','edge_function',
    'A short-lived merchant collection code was issued to the recipient.',
    pg_catalog.jsonb_build_object('collection_order_id',v_order.id,'expires_at',p_expires_at)
  );

  RETURN pg_catalog.jsonb_build_object(
    'collection_order_id',v_order.id,
    'expires_at',p_expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_digital_gift_collection_pass_atomic(UUID,TEXT,TEXT,TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_digital_gift_collection_pass_atomic(UUID,TEXT,TEXT,TIMESTAMPTZ)
  TO service_role;

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      collection_pass_used_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collection_pass_used_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','delivered','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;

       OR v_order.collection_pass_hash IS DISTINCT FROM p_collection_pass_hash
       OR v_order.collection_pass_used_at IS NOT NULL
       OR v_order.collection_pass_expires_at IS NULL
       OR v_order.collection_pass_expires_at <= pg_catalog.clock_timestamp()
    THEN
      RAISE EXCEPTION 'The recipient collection code is invalid or expired.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.status NOT IN ('activated','delivered','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
),
  ADD COLUMN IF NOT EXISTS collection_pass_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collection_pass_used_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_collection_order_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.marketplace_merchants(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_membership_id UUID NOT NULL REFERENCES public.marketplace_merchant_memberships(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted','declined','marked_ready','collected')),
  previous_status TEXT NOT NULL,
  next_status TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_order_idx
  ON public.digital_gift_product_collection_order_events(order_id,created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_collection_order_events_merchant_idx
  ON public.digital_gift_product_collection_order_events(merchant_id,created_at DESC);

ALTER TABLE public.digital_gift_product_collection_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_collection_order_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.digital_gift_product_collection_order_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_collection_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Merchant collection order events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_collection_event_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS digital_gift_collection_order_events_immutable
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER digital_gift_collection_order_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_collection_event_mutation();

CREATE OR REPLACE FUNCTION public.merchant_transition_digital_gift_collection_order(
  p_order_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL,
  p_collection_pass_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_membership public.marketplace_merchant_memberships%ROWTYPE;
  v_merchant public.marketplace_merchants%ROWTYPE;
  v_previous_status TEXT;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role'
     OR p_order_id IS NULL OR p_actor_user_id IS NULL
     OR p_action NOT IN ('accept','decline','mark_ready','collect')
     OR (p_note IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_note)) > 500)
     OR (p_action = 'decline' AND pg_catalog.length(pg_catalog.btrim(COALESCE(p_note,''))) < 5)
  THEN
    RAISE EXCEPTION 'Merchant collection action is invalid.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Merchant collection order was not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_membership
  FROM public.marketplace_merchant_memberships mm
  WHERE mm.merchant_id = v_order.merchant_id
    AND mm.user_id = p_actor_user_id
    AND mm.membership_status = 'active'
  FOR SHARE;
  IF NOT FOUND OR v_membership.member_role NOT IN ('merchant_owner','merchant_admin','store_manager') THEN
    RAISE EXCEPTION 'This merchant account is not authorised to process collection orders.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_merchant
  FROM public.marketplace_merchants m
  WHERE m.id = v_order.merchant_id
  FOR SHARE;
  IF NOT FOUND OR v_merchant.merchant_status <> 'active'
     OR v_merchant.verification_status <> 'verified'
     OR v_merchant.agreement_status <> 'signed'
  THEN
    RAISE EXCEPTION 'Merchant account is not currently eligible for collection operations.' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_transactions p
    WHERE p.id = v_order.payment_transaction_id
      AND p.status = 'succeeded'
      AND p.amount_minor = v_order.total_price_minor
      AND p.currency_code = 'NGN'
  ) THEN
    RAISE EXCEPTION 'The merchant collection order has no matching successful payment.' USING ERRCODE = '55000';
  END IF;

  v_previous_status := v_order.status;
  IF p_action = 'accept' THEN
    IF v_order.status <> 'awaiting_merchant_confirmation' THEN
      RAISE EXCEPTION 'Only orders awaiting merchant confirmation can be accepted.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'confirmed';
    v_event_type := 'accepted';
  ELSIF p_action = 'decline' THEN
    IF v_order.status NOT IN ('awaiting_merchant_confirmation','merchant_attention_required') THEN
      RAISE EXCEPTION 'This order can no longer be declined.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'refund_pending';
    v_event_type := 'declined';
  ELSIF p_action = 'mark_ready' THEN
    IF v_order.status <> 'confirmed' THEN
      RAISE EXCEPTION 'Only confirmed orders can be marked ready for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'ready_for_collection';
    v_event_type := 'marked_ready';
  ELSE
    IF v_order.status <> 'ready_for_collection' THEN
      RAISE EXCEPTION 'Only ready orders can be completed at collection.' USING ERRCODE = '55000';
    END IF;
    IF p_collection_pass_hash IS NULL
       OR p_collection_pass_hash !~ '^[a-f0-9]{64}$'
    THEN
      RAISE EXCEPTION 'A valid recipient collection credential is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = v_order.gift_id
    FOR UPDATE;
    IF NOT FOUND OR v_gift.redemption_secret_hash IS DISTINCT FROM p_collection_pass_hash THEN
      RAISE EXCEPTION 'The recipient collection credential is invalid.' USING ERRCODE = '22023';
    END IF;
    IF v_gift.status NOT IN ('activated','opened') THEN
      RAISE EXCEPTION 'The gift is not in a state eligible for collection.' USING ERRCODE = '55000';
    END IF;
    v_next_status := 'collected';
    v_event_type := 'collected';
  END IF;

  UPDATE public.digital_gift_product_collection_orders
  SET status = v_next_status,
      merchant_response_note = CASE WHEN p_note IS NULL THEN merchant_response_note ELSE pg_catalog.btrim(p_note) END,
      merchant_responded_at = CASE WHEN p_action IN ('accept','decline') THEN pg_catalog.clock_timestamp() ELSE merchant_responded_at END,
      confirmed_at = CASE WHEN p_action = 'accept' THEN pg_catalog.clock_timestamp() ELSE confirmed_at END,
      ready_for_collection_at = CASE WHEN p_action = 'mark_ready' THEN pg_catalog.clock_timestamp() ELSE ready_for_collection_at END,
      collected_at = CASE WHEN p_action = 'collect' THEN pg_catalog.clock_timestamp() ELSE collected_at END,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_order.id;

  IF p_action = 'collect' THEN
    UPDATE public.digital_gifts
    SET status = 'redeemed',
        remaining_value_minor = 0,
        fully_redeemed_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_gift.id AND status IN ('activated','opened');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift could not be completed after collection.';
    END IF;
  END IF;

  INSERT INTO public.digital_gift_product_collection_order_events(
    order_id,merchant_id,actor_user_id,actor_membership_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_order.id,v_order.merchant_id,p_actor_user_id,v_membership.id,
    v_event_type,v_previous_status,v_next_status,
    CASE WHEN p_action='collect' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_note),'') END
  );

  RETURN pg_catalog.jsonb_build_object(
    'order_id',v_order.id,
    'gift_id',v_order.gift_id,
    'merchant_id',v_order.merchant_id,
    'previous_status',v_previous_status,
    'status',v_next_status,
    'action',p_action,
    'completed_at',CASE WHEN p_action='collect' THEN pg_catalog.clock_timestamp() ELSE NULL END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merchant_transition_digital_gift_collection_order(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
