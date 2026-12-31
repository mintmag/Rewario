-- Refund request ledger for declined merchant-product digital gift orders.
-- Provider refund capability remains gated by payment_providers.supports_refunds.
BEGIN;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_refund_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_order_id UUID NOT NULL UNIQUE REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id) ON DELETE RESTRICT,
  payment_transaction_id UUID NOT NULL UNIQUE REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,
  provider_id UUID NOT NULL REFERENCES public.payment_providers(id) ON DELETE RESTRICT,
  provider_code TEXT NOT NULL CHECK (provider_code ~ '^[a-z0-9][a-z0-9_-]{1,39}
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  confirmed_amount_minor BIGINT CHECK (confirmed_amount_minor IS NULL OR confirmed_amount_minor > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code = 'NGN'),
  request_reference TEXT NOT NULL UNIQUE CHECK (request_reference ~ '^RWREF-[A-F0-9]{32}$'),
  status TEXT NOT NULL CHECK (status IN (
    'pending','manual_review','submitted','processing','processed','failed','cancelled'
  )),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  provider_refund_id TEXT,
  external_refund_reference TEXT,
  provider_status TEXT,
  admin_note TEXT,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_product_refunds_status_created_idx
  ON public.digital_gift_product_refund_requests(status,created_at ASC);
CREATE INDEX IF NOT EXISTS digital_gift_product_refunds_provider_idx
  ON public.digital_gift_product_refund_requests(provider_code,status,created_at ASC);
CREATE UNIQUE INDEX IF NOT EXISTS digital_gift_product_refunds_external_reference_uidx
  ON public.digital_gift_product_refund_requests(provider_code,external_refund_reference)
  WHERE external_refund_reference IS NOT NULL;

ALTER TABLE public.digital_gift_product_refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_refund_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.digital_gift_product_refund_requests TO service_role;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_refund_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_request_id UUID NOT NULL REFERENCES public.digital_gift_product_refund_requests(id) ON DELETE RESTRICT,
  collection_order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('merchant','admin','system')),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created','marked_submitted','marked_processing','marked_processed',
    'marked_failed','returned_to_review'
  )),
  previous_status TEXT,
  next_status TEXT NOT NULL,
  note TEXT,
  external_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_product_refund_events_request_idx
  ON public.digital_gift_product_refund_events(refund_request_id,created_at DESC);

ALTER TABLE public.digital_gift_product_refund_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_refund_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON TABLE public.digital_gift_product_refund_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_product_refund_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Refund events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_product_refund_event_mutation()
  FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS digital_gift_product_refund_events_immutable
  ON public.digital_gift_product_refund_events;
CREATE TRIGGER digital_gift_product_refund_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_refund_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_product_refund_event_mutation();

CREATE OR REPLACE FUNCTION private.create_digital_gift_product_refund_request_on_decline()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_request public.digital_gift_product_refund_requests%ROWTYPE;
  v_status TEXT;
  v_reference TEXT;
BEGIN
  IF NEW.event_type <> 'declined' THEN RETURN NEW; END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id=NEW.order_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'refund_pending' THEN
    RAISE EXCEPTION 'Declined collection order is not in refund-pending state.';
  END IF;

  SELECT * INTO v_payment
  FROM public.payment_transactions p
  WHERE p.id=v_order.payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND OR v_payment.status <> 'succeeded'
     OR v_payment.amount_minor <= v_payment.refunded_amount_minor
     OR v_payment.currency_code <> 'NGN'
  THEN
    RAISE EXCEPTION 'Declined collection order has no refundable successful payment.';
  END IF;

  SELECT * INTO v_provider
  FROM public.payment_providers pp
  WHERE pp.id=v_payment.provider_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment provider configuration was not found.'; END IF;

  v_status := CASE WHEN v_provider.supports_refunds THEN 'pending' ELSE 'manual_review' END;
  v_reference := 'RWREF-' || pg_catalog.upper(pg_catalog.replace(v_payment.id::TEXT,'-',''));

  INSERT INTO public.digital_gift_product_refund_requests(
    collection_order_id,gift_id,payment_transaction_id,provider_id,provider_code,
    amount_minor,currency_code,request_reference,status,reason
  ) VALUES (
    v_order.id,v_order.gift_id,v_payment.id,v_payment.provider_id,v_provider.provider_code,
    v_payment.amount_minor-v_payment.refunded_amount_minor,'NGN',v_reference,v_status,
    pg_catalog.left(pg_catalog.coalesce(NULLIF(pg_catalog.btrim(NEW.note),''),'Merchant could not fulfil the paid product order.'),500)
  )
  ON CONFLICT (payment_transaction_id) DO NOTHING
  RETURNING * INTO v_request;

  IF NOT FOUND THEN
    SELECT * INTO v_request
    FROM public.digital_gift_product_refund_requests r
    WHERE r.payment_transaction_id=v_payment.id;
  END IF;

  IF NOT FOUND THEN RAISE EXCEPTION 'Refund request could not be recorded.'; END IF;

  INSERT INTO public.digital_gift_product_refund_events(
    refund_request_id,collection_order_id,actor_type,actor_user_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_request.id,v_order.id,'merchant',NEW.actor_user_id,'created',
    NULL,v_request.status,NEW.note
  ) ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.create_digital_gift_product_refund_request_on_decline()
  FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS create_digital_gift_product_refund_request_on_decline
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER create_digital_gift_product_refund_request_on_decline
AFTER INSERT ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.create_digital_gift_product_refund_request_on_decline();

CREATE OR REPLACE FUNCTION public.admin_transition_digital_gift_product_refund(
  p_refund_request_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_external_reference TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_confirmed_amount_minor BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_request public.digital_gift_product_refund_requests%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role',true) IS DISTINCT FROM 'service_role'
     OR p_refund_request_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('mark_submitted','mark_processing','confirm_processed','mark_failed','return_to_review')
     OR p_note IS NULL OR pg_catalog.length(pg_catalog.btrim(p_note)) NOT BETWEEN 5 AND 500
     OR (p_external_reference IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_external_reference)) NOT BETWEEN 4 AND 160)
     OR (p_confirmed_amount_minor IS NOT NULL AND p_confirmed_amount_minor <= 0)
  THEN
    RAISE EXCEPTION 'Refund review action is invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_request
  FROM public.digital_gift_product_refund_requests r
  WHERE r.id=p_refund_request_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund request was not found.' USING ERRCODE='P0002'; END IF;

  SELECT * INTO v_payment
  FROM public.payment_transactions p
  WHERE p.id=v_request.payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund payment transaction was not found.'; END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id=v_request.collection_order_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund collection order was not found.'; END IF;

  SELECT * INTO v_gift
  FROM public.digital_gifts g
  WHERE g.id=v_request.gift_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund gift was not found.'; END IF;

  IF v_request.status='processed' AND p_action='confirm_processed' THEN
    RETURN pg_catalog.jsonb_build_object('refund_request_id',v_request.id,'status','processed','replayed',TRUE);
  END IF;

  IF v_payment.status NOT IN ('succeeded','partially_refunded')
     OR v_payment.amount_minor-v_payment.refunded_amount_minor < v_request.amount_minor
     OR v_order.status <> 'refund_pending'
  THEN
    RAISE EXCEPTION 'Refund request no longer matches the payment and collection order.' USING ERRCODE='55000';
  END IF;

  IF p_action='mark_submitted' THEN
    IF v_request.status NOT IN ('pending','manual_review','failed') OR p_external_reference IS NULL THEN
      RAISE EXCEPTION 'A pending or reviewed refund with a provider reference is required.' USING ERRCODE='55000';
    END IF;
    v_next_status:='submitted'; v_event_type:='marked_submitted';
  ELSIF p_action='mark_processing' THEN
    IF v_request.status<>'submitted' THEN RAISE EXCEPTION 'Only submitted refunds can enter processing.' USING ERRCODE='55000'; END IF;
    v_next_status:='processing'; v_event_type:='marked_processing';
  ELSIF p_action='confirm_processed' THEN
    IF v_request.status NOT IN ('submitted','processing') OR p_external_reference IS NULL
       OR p_confirmed_amount_minor IS DISTINCT FROM v_request.amount_minor THEN
      RAISE EXCEPTION 'A submitted refund with matching amount and external evidence is required.' USING ERRCODE='55000';
    END IF;
    v_next_status:='processed'; v_event_type:='marked_processed';
  ELSIF p_action='mark_failed' THEN
    IF v_request.status NOT IN ('submitted','processing') THEN RAISE EXCEPTION 'Only submitted refunds can be marked failed.' USING ERRCODE='55000'; END IF;
    v_next_status:='failed'; v_event_type:='marked_failed';
  ELSE
    IF v_request.status NOT IN ('pending','submitted','processing','failed') THEN RAISE EXCEPTION 'This refund cannot be returned to manual review.' USING ERRCODE='55000'; END IF;
    v_next_status:='manual_review'; v_event_type:='returned_to_review';
  END IF;

  UPDATE public.digital_gift_product_refund_requests
  SET status=v_next_status,
      external_refund_reference=COALESCE(NULLIF(pg_catalog.btrim(p_external_reference),''),external_refund_reference),
      provider_status=CASE WHEN p_action='confirm_processed' THEN 'processed' WHEN p_action='mark_failed' THEN 'failed' ELSE provider_status END,
      admin_note=pg_catalog.btrim(p_note),
      confirmed_amount_minor=CASE WHEN p_action='confirm_processed' THEN p_confirmed_amount_minor ELSE confirmed_amount_minor END,
      reviewed_by=p_actor_user_id,
      reviewed_at=pg_catalog.clock_timestamp(),
      submitted_at=CASE WHEN p_action='mark_submitted' THEN pg_catalog.clock_timestamp() ELSE submitted_at END,
      processed_at=CASE WHEN p_action='confirm_processed' THEN pg_catalog.clock_timestamp() ELSE processed_at END,
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_request.id;

  IF p_action='confirm_processed' THEN
    UPDATE public.payment_transactions
    SET refunded_amount_minor=refunded_amount_minor+v_request.amount_minor,
        status=CASE WHEN refunded_amount_minor+v_request.amount_minor>=amount_minor THEN 'refunded' ELSE 'partially_refunded' END,
        updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_payment.id;

    UPDATE public.digital_gift_product_collection_orders
    SET status='refunded',updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_order.id AND status='refund_pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Collection order could not be marked refunded.'; END IF;

    UPDATE public.digital_gifts
    SET status='refunded',remaining_value_minor=0,refunded_at=pg_catalog.clock_timestamp(),updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_gift.id AND status NOT IN ('refunded','cancelled');
    IF NOT FOUND THEN RAISE EXCEPTION 'Gift could not be marked refunded.'; END IF;
  END IF;

  INSERT INTO public.digital_gift_product_refund_events(
    refund_request_id,collection_order_id,actor_type,actor_user_id,event_type,
    previous_status,next_status,note,external_reference
  ) VALUES (
    v_request.id,v_order.id,'admin',p_actor_user_id,v_event_type,
    v_request.status,v_next_status,pg_catalog.btrim(p_note),p_external_reference
  );

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,
    processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,
    CASE WHEN p_action='confirm_processed' THEN 'refund.processed' WHEN p_action='mark_failed' THEN 'refund.failed' ELSE 'refund.review.updated' END,
    'admin','manual-refund:'||v_request.id::TEXT,'processed',
    pg_catalog.jsonb_build_object('refund_request_id',v_request.id,'status',v_next_status,'external_reference',p_external_reference,'actor_user_id',p_actor_user_id)
  ) ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'refund_request_id',v_request.id,
    'collection_order_id',v_order.id,
    'payment_transaction_id',v_payment.id,
    'status',v_next_status,
    'replayed',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_transition_digital_gift_product_refund(UUID,UUID,TEXT,TEXT,TEXT,BIGINT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_transition_digital_gift_product_refund(UUID,UUID,TEXT,TEXT,TEXT,BIGINT)
  TO service_role;

COMMIT;
),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code = 'NGN'),
  request_reference TEXT NOT NULL UNIQUE CHECK (request_reference ~ '^RWREF-[A-F0-9]{32}$'),
  status TEXT NOT NULL CHECK (status IN (
    'pending','manual_review','submitted','processing','processed','failed','cancelled'
  )),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 500),
  provider_refund_id TEXT,
  external_refund_reference TEXT,
  provider_status TEXT,
  admin_note TEXT,
  reviewed_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_product_refunds_status_created_idx
  ON public.digital_gift_product_refund_requests(status,created_at ASC);
CREATE INDEX IF NOT EXISTS digital_gift_product_refunds_provider_idx
  ON public.digital_gift_product_refund_requests(provider_code,status,created_at ASC);

ALTER TABLE public.digital_gift_product_refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_refund_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.digital_gift_product_refund_requests TO service_role;

CREATE TABLE IF NOT EXISTS public.digital_gift_product_refund_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_request_id UUID NOT NULL REFERENCES public.digital_gift_product_refund_requests(id) ON DELETE RESTRICT,
  collection_order_id UUID NOT NULL REFERENCES public.digital_gift_product_collection_orders(id) ON DELETE RESTRICT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('merchant','admin','system')),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created','marked_submitted','marked_processing','marked_processed',
    'marked_failed','returned_to_review'
  )),
  previous_status TEXT,
  next_status TEXT NOT NULL,
  note TEXT,
  external_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digital_gift_product_refund_events_request_idx
  ON public.digital_gift_product_refund_events(refund_request_id,created_at DESC);

ALTER TABLE public.digital_gift_product_refund_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_product_refund_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON TABLE public.digital_gift_product_refund_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_digital_gift_product_refund_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Refund events are immutable.';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_digital_gift_product_refund_event_mutation()
  FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS digital_gift_product_refund_events_immutable
  ON public.digital_gift_product_refund_events;
CREATE TRIGGER digital_gift_product_refund_events_immutable
BEFORE UPDATE OR DELETE ON public.digital_gift_product_refund_events
FOR EACH ROW EXECUTE FUNCTION private.reject_digital_gift_product_refund_event_mutation();

CREATE OR REPLACE FUNCTION private.create_digital_gift_product_refund_request_on_decline()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_provider public.payment_providers%ROWTYPE;
  v_request public.digital_gift_product_refund_requests%ROWTYPE;
  v_status TEXT;
  v_reference TEXT;
BEGIN
  IF NEW.event_type <> 'declined' THEN RETURN NEW; END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id=NEW.order_id
  FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'refund_pending' THEN
    RAISE EXCEPTION 'Declined collection order is not in refund-pending state.';
  END IF;

  SELECT * INTO v_payment
  FROM public.payment_transactions p
  WHERE p.id=v_order.payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND OR v_payment.status <> 'succeeded'
     OR v_payment.amount_minor <= v_payment.refunded_amount_minor
     OR v_payment.currency_code <> 'NGN'
  THEN
    RAISE EXCEPTION 'Declined collection order has no refundable successful payment.';
  END IF;

  SELECT * INTO v_provider
  FROM public.payment_providers pp
  WHERE pp.id=v_payment.provider_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment provider configuration was not found.'; END IF;

  v_status := CASE WHEN v_provider.supports_refunds THEN 'pending' ELSE 'manual_review' END;
  v_reference := 'RWREF-' || pg_catalog.upper(pg_catalog.replace(v_payment.id::TEXT,'-',''));

  INSERT INTO public.digital_gift_product_refund_requests(
    collection_order_id,gift_id,payment_transaction_id,provider_id,provider_code,
    amount_minor,currency_code,request_reference,status,reason
  ) VALUES (
    v_order.id,v_order.gift_id,v_payment.id,v_payment.provider_id,v_provider.provider_code,
    v_payment.amount_minor-v_payment.refunded_amount_minor,'NGN',v_reference,v_status,
    pg_catalog.left(pg_catalog.coalesce(NULLIF(pg_catalog.btrim(NEW.note),''),'Merchant could not fulfil the paid product order.'),500)
  )
  ON CONFLICT (payment_transaction_id) DO NOTHING
  RETURNING * INTO v_request;

  IF NOT FOUND THEN
    SELECT * INTO v_request
    FROM public.digital_gift_product_refund_requests r
    WHERE r.payment_transaction_id=v_payment.id;
  END IF;

  IF NOT FOUND THEN RAISE EXCEPTION 'Refund request could not be recorded.'; END IF;

  INSERT INTO public.digital_gift_product_refund_events(
    refund_request_id,collection_order_id,actor_type,actor_user_id,event_type,
    previous_status,next_status,note
  ) VALUES (
    v_request.id,v_order.id,'merchant',NEW.actor_user_id,'created',
    NULL,v_request.status,NEW.note
  ) ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.create_digital_gift_product_refund_request_on_decline()
  FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS create_digital_gift_product_refund_request_on_decline
  ON public.digital_gift_product_collection_order_events;
CREATE TRIGGER create_digital_gift_product_refund_request_on_decline
AFTER INSERT ON public.digital_gift_product_collection_order_events
FOR EACH ROW EXECUTE FUNCTION private.create_digital_gift_product_refund_request_on_decline();

CREATE OR REPLACE FUNCTION public.admin_transition_digital_gift_product_refund(
  p_refund_request_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_external_reference TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_request public.digital_gift_product_refund_requests%ROWTYPE;
  v_payment public.payment_transactions%ROWTYPE;
  v_order public.digital_gift_product_collection_orders%ROWTYPE;
  v_gift public.digital_gifts%ROWTYPE;
  v_next_status TEXT;
  v_event_type TEXT;
BEGIN
  IF pg_catalog.current_setting('request.jwt.claim.role',true) IS DISTINCT FROM 'service_role'
     OR p_refund_request_id IS NULL OR p_actor_user_id IS NULL OR p_action IS NULL
     OR p_action NOT IN ('mark_submitted','mark_processing','confirm_processed','mark_failed','return_to_review')
     OR p_note IS NULL OR pg_catalog.length(pg_catalog.btrim(p_note)) NOT BETWEEN 5 AND 500
     OR (p_external_reference IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_external_reference)) NOT BETWEEN 4 AND 160)
  THEN
    RAISE EXCEPTION 'Refund review action is invalid.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_request
  FROM public.digital_gift_product_refund_requests r
  WHERE r.id=p_refund_request_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund request was not found.' USING ERRCODE='P0002'; END IF;

  SELECT * INTO v_payment
  FROM public.payment_transactions p
  WHERE p.id=v_request.payment_transaction_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund payment transaction was not found.'; END IF;

  SELECT * INTO v_order
  FROM public.digital_gift_product_collection_orders o
  WHERE o.id=v_request.collection_order_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund collection order was not found.'; END IF;

  SELECT * INTO v_gift
  FROM public.digital_gifts g
  WHERE g.id=v_request.gift_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund gift was not found.'; END IF;

  IF v_request.status='processed' AND p_action='confirm_processed' THEN
    RETURN pg_catalog.jsonb_build_object('refund_request_id',v_request.id,'status','processed','replayed',TRUE);
  END IF;

  IF v_payment.status NOT IN ('succeeded','partially_refunded')
     OR v_payment.amount_minor-v_payment.refunded_amount_minor < v_request.amount_minor
     OR v_order.status <> 'refund_pending'
  THEN
    RAISE EXCEPTION 'Refund request no longer matches the payment and collection order.' USING ERRCODE='55000';
  END IF;

  IF p_action='mark_submitted' THEN
    IF v_request.status NOT IN ('pending','manual_review','failed') OR p_external_reference IS NULL THEN
      RAISE EXCEPTION 'A pending or reviewed refund with a provider reference is required.' USING ERRCODE='55000';
    END IF;
    v_next_status:='submitted'; v_event_type:='marked_submitted';
  ELSIF p_action='mark_processing' THEN
    IF v_request.status<>'submitted' THEN RAISE EXCEPTION 'Only submitted refunds can enter processing.' USING ERRCODE='55000'; END IF;
    v_next_status:='processing'; v_event_type:='marked_processing';
  ELSIF p_action='confirm_processed' THEN
    IF v_request.status NOT IN ('submitted','processing') OR p_external_reference IS NULL THEN
      RAISE EXCEPTION 'A submitted refund with external evidence is required.' USING ERRCODE='55000';
    END IF;
    v_next_status:='processed'; v_event_type:='marked_processed';
  ELSIF p_action='mark_failed' THEN
    IF v_request.status NOT IN ('submitted','processing') THEN RAISE EXCEPTION 'Only submitted refunds can be marked failed.' USING ERRCODE='55000'; END IF;
    v_next_status:='failed'; v_event_type:='marked_failed';
  ELSE
    IF v_request.status NOT IN ('pending','submitted','failed') THEN RAISE EXCEPTION 'This refund cannot be returned to manual review.' USING ERRCODE='55000'; END IF;
    v_next_status:='manual_review'; v_event_type:='returned_to_review';
  END IF;

  UPDATE public.digital_gift_product_refund_requests
  SET status=v_next_status,
      external_refund_reference=COALESCE(NULLIF(pg_catalog.btrim(p_external_reference),''),external_refund_reference),
      provider_status=CASE WHEN p_action='confirm_processed' THEN 'processed' WHEN p_action='mark_failed' THEN 'failed' ELSE provider_status END,
      admin_note=pg_catalog.btrim(p_note),
      reviewed_by=p_actor_user_id,
      reviewed_at=pg_catalog.clock_timestamp(),
      submitted_at=CASE WHEN p_action='mark_submitted' THEN pg_catalog.clock_timestamp() ELSE submitted_at END,
      processed_at=CASE WHEN p_action='confirm_processed' THEN pg_catalog.clock_timestamp() ELSE processed_at END,
      updated_at=pg_catalog.clock_timestamp()
  WHERE id=v_request.id;

  IF p_action='confirm_processed' THEN
    UPDATE public.payment_transactions
    SET refunded_amount_minor=refunded_amount_minor+v_request.amount_minor,
        status=CASE WHEN refunded_amount_minor+v_request.amount_minor>=amount_minor THEN 'refunded' ELSE 'partially_refunded' END,
        updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_payment.id;

    UPDATE public.digital_gift_product_collection_orders
    SET status='refunded',updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_order.id AND status='refund_pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Collection order could not be marked refunded.'; END IF;

    UPDATE public.digital_gifts
    SET status='refunded',remaining_value_minor=0,refunded_at=pg_catalog.clock_timestamp(),updated_at=pg_catalog.clock_timestamp()
    WHERE id=v_gift.id AND status NOT IN ('refunded','cancelled');
    IF NOT FOUND THEN RAISE EXCEPTION 'Gift could not be marked refunded.'; END IF;
  END IF;

  INSERT INTO public.digital_gift_product_refund_events(
    refund_request_id,collection_order_id,actor_type,actor_user_id,event_type,
    previous_status,next_status,note,external_reference
  ) VALUES (
    v_request.id,v_order.id,'admin',p_actor_user_id,v_event_type,
    v_request.status,v_next_status,pg_catalog.btrim(p_note),p_external_reference
  );

  INSERT INTO public.payment_events(
    transaction_id,provider_id,event_type,event_source,idempotency_key,
    processing_status,payload_summary
  ) VALUES (
    v_payment.id,v_payment.provider_id,
    CASE WHEN p_action='confirm_processed' THEN 'refund.processed' WHEN p_action='mark_failed' THEN 'refund.failed' ELSE 'refund.review.updated' END,
    'admin','manual-refund:'||v_request.id::TEXT,'processed',
    pg_catalog.jsonb_build_object('refund_request_id',v_request.id,'status',v_next_status,'external_reference',p_external_reference,'actor_user_id',p_actor_user_id)
  ) ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'refund_request_id',v_request.id,
    'collection_order_id',v_order.id,
    'payment_transaction_id',v_payment.id,
    'status',v_next_status,
    'replayed',FALSE
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_transition_digital_gift_product_refund(UUID,UUID,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_transition_digital_gift_product_refund(UUID,UUID,TEXT,TEXT,TEXT)
  TO service_role;

COMMIT;
