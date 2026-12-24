-- REWARIO — MIGRATION 107
-- Atomic Rewards points + inventory reservations and idempotent cancellation.
BEGIN;

CREATE TABLE IF NOT EXISTS public.reward_redemption_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  redemption_id UUID NOT NULL UNIQUE
    REFERENCES public.reward_redemptions(id) ON DELETE RESTRICT,
  catalogue_item_id UUID NOT NULL
    REFERENCES public.reward_catalogue_items(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity = 1),
  stock_reserved BOOLEAN NOT NULL,
  reservation_status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (reservation_status IN ('reserved','released','consumed')),
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reward_redemption_reservations_status
  ON public.reward_redemption_reservations(reservation_status, reserved_at);

CREATE TABLE IF NOT EXISTS public.reward_redemption_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  redemption_id UUID NOT NULL
    REFERENCES public.reward_redemptions(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'points_and_stock_reserved',
    'reservation_cancelled',
    'fulfilment_started',
    'fulfilment_completed',
    'fulfilment_failed',
    'points_reversed',
    'manual_review'
  )),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  event_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reward_redemption_events_redemption
  ON public.reward_redemption_events(redemption_id, created_at);

ALTER TABLE public.reward_redemption_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_redemption_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reward_redemption_reservations,
  public.reward_redemption_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.reward_redemption_reservations TO service_role;
GRANT SELECT, INSERT ON TABLE public.reward_redemption_events TO service_role;

CREATE OR REPLACE FUNCTION private.reject_reward_redemption_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Reward redemption events are append-only';
END;
$$;

DROP TRIGGER IF EXISTS reward_redemption_events_append_only
  ON public.reward_redemption_events;
CREATE TRIGGER reward_redemption_events_append_only
  BEFORE UPDATE OR DELETE ON public.reward_redemption_events
  FOR EACH ROW EXECUTE FUNCTION private.reject_reward_redemption_event_mutation();

REVOKE ALL ON FUNCTION private.reject_reward_redemption_event_mutation()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reserve_reward_redemption_atomic(
  p_user_id UUID,
  p_catalogue_item_id UUID,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.reward_accounts%ROWTYPE;
  v_item public.reward_catalogue_items%ROWTYPE;
  v_existing public.reward_redemptions%ROWTYPE;
  v_redemption public.reward_redemptions%ROWTYPE;
  v_reservation public.reward_redemption_reservations%ROWTYPE;
  v_stock_reserved BOOLEAN;
  v_reference TEXT;
  v_ledger_id UUID;
  v_user_count BIGINT;
BEGIN
  IF p_user_id IS NULL OR p_catalogue_item_id IS NULL
     OR p_idempotency_key IS NULL
     OR length(btrim(p_idempotency_key)) < 16
     OR length(p_idempotency_key) > 128
     OR p_idempotency_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'Invalid Rewards redemption request';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::TEXT || ':reward_points', 0)
  );

  INSERT INTO public.reward_accounts(user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_account
  FROM public.reward_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rewards account could not be created';
  END IF;

  SELECT * INTO v_existing
  FROM public.reward_redemptions
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.catalogue_item_id <> p_catalogue_item_id THEN
      RAISE EXCEPTION 'Idempotency key was already used for another reward';
    END IF;
    SELECT * INTO v_reservation
    FROM public.reward_redemption_reservations
    WHERE redemption_id = v_existing.id;
    RETURN pg_catalog.jsonb_build_object(
      'redemption_id', v_existing.id,
      'redemption_reference', v_existing.redemption_reference,
      'redemption_status', v_existing.redemption_status,
      'points_cost', v_existing.points_cost::TEXT,
      'reservation_status', COALESCE(v_reservation.reservation_status, 'unknown'),
      'replayed', TRUE
    );
  END IF;

  IF v_account.account_status <> 'active' THEN
    RAISE EXCEPTION 'Rewards account is not eligible';
  END IF;

  SELECT * INTO v_item
  FROM public.reward_catalogue_items
  WHERE id = p_catalogue_item_id
  FOR UPDATE;
  IF NOT FOUND OR v_item.item_status <> 'active'
     OR (v_item.starts_at IS NOT NULL AND v_item.starts_at > NOW())
     OR (v_item.ends_at IS NOT NULL AND v_item.ends_at <= NOW())
     OR (v_item.country_code IS NOT NULL AND v_item.country_code <> 'NG') THEN
    RAISE EXCEPTION 'Rewards catalogue item is not available';
  END IF;

  IF v_item.available_quantity IS NOT NULL AND v_item.available_quantity < 1 THEN
    RAISE EXCEPTION 'Rewards catalogue item is out of stock';
  END IF;

  IF v_item.per_user_limit IS NOT NULL THEN
    SELECT count(*) INTO v_user_count
    FROM public.reward_redemptions
    WHERE user_id = p_user_id
      AND catalogue_item_id = p_catalogue_item_id
      AND redemption_status NOT IN ('cancelled','rejected','failed','reversed');
    IF v_user_count >= v_item.per_user_limit THEN
      RAISE EXCEPTION 'Rewards per-user redemption limit has been reached';
    END IF;
  END IF;

  IF v_account.points_balance < v_item.points_cost THEN
    RAISE EXCEPTION 'Insufficient reward points';
  END IF;

  v_stock_reserved := v_item.available_quantity IS NOT NULL;
  IF v_stock_reserved THEN
    UPDATE public.reward_catalogue_items
    SET available_quantity = available_quantity - 1,
        updated_at = NOW()
    WHERE id = v_item.id AND available_quantity > 0;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rewards catalogue item is out of stock';
    END IF;
  END IF;

  v_reference := 'RWR-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 16));
  INSERT INTO public.reward_redemptions(
    redemption_reference, user_id, reward_account_id, catalogue_item_id,
    points_cost, redemption_status, idempotency_key
  ) VALUES (
    v_reference, p_user_id, v_account.id, v_item.id,
    v_item.points_cost, 'requested', p_idempotency_key
  ) RETURNING * INTO v_redemption;

  v_ledger_id := public.post_reward_points_entry(
    p_user_id, 'redemption', 'debit', v_item.points_cost,
    'reward-redemption-debit:' || v_redemption.id::TEXT,
    'reward_redemption', v_redemption.id,
    'Rewario Rewards redemption points reservation',
    NULL,
    pg_catalog.jsonb_build_object('redemption_reference', v_reference)
  );

  UPDATE public.reward_redemptions
  SET redemption_status = 'points_reserved', updated_at = NOW()
  WHERE id = v_redemption.id
  RETURNING * INTO v_redemption;

  INSERT INTO public.reward_redemption_reservations(
    redemption_id, catalogue_item_id, stock_reserved, reservation_status
  ) VALUES (v_redemption.id, v_item.id, v_stock_reserved, 'reserved');

  INSERT INTO public.reward_redemption_events(
    redemption_id, event_type, actor_user_id, event_data
  ) VALUES (
    v_redemption.id, 'points_and_stock_reserved', p_user_id,
    pg_catalog.jsonb_build_object(
      'points_cost', v_item.points_cost::TEXT,
      'stock_reserved', v_stock_reserved,
      'ledger_entry_id', v_ledger_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'redemption_id', v_redemption.id,
    'redemption_reference', v_reference,
    'redemption_status', v_redemption.redemption_status,
    'points_cost', v_item.points_cost::TEXT,
    'reservation_status', 'reserved',
    'replayed', FALSE
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_reward_redemption_atomic(
  p_user_id UUID,
  p_redemption_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_redemption public.reward_redemptions%ROWTYPE;
  v_reservation public.reward_redemption_reservations%ROWTYPE;
  v_account public.reward_accounts%ROWTYPE;
  v_item public.reward_catalogue_items%ROWTYPE;
  v_existing public.reward_points_ledger%ROWTYPE;
  v_new_balance BIGINT;
  v_refund_key TEXT;
BEGIN
  IF p_user_id IS NULL OR p_redemption_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Rewards cancellation request';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::TEXT || ':reward_points', 0)
  );

  SELECT * INTO v_redemption
  FROM public.reward_redemptions
  WHERE id = p_redemption_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rewards redemption was not found';
  END IF;

  IF v_redemption.redemption_status = 'cancelled' THEN
    RETURN pg_catalog.jsonb_build_object(
      'redemption_id', v_redemption.id,
      'redemption_status', 'cancelled',
      'refunded', TRUE,
      'replayed', TRUE
    );
  END IF;

  IF v_redemption.redemption_status NOT IN ('points_reserved','approved') THEN
    RAISE EXCEPTION 'This Rewards redemption can no longer be cancelled';
  END IF;

  SELECT * INTO v_reservation
  FROM public.reward_redemption_reservations
  WHERE redemption_id = v_redemption.id
  FOR UPDATE;
  IF NOT FOUND OR v_reservation.reservation_status <> 'reserved' THEN
    RAISE EXCEPTION 'Rewards reservation is not in a cancellable state';
  END IF;

  SELECT * INTO v_account
  FROM public.reward_accounts
  WHERE id = v_redemption.reward_account_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rewards account was not found';
  END IF;

  v_refund_key := 'reward-redemption-refund:' || v_redemption.id::TEXT;
  SELECT * INTO v_existing
  FROM public.reward_points_ledger
  WHERE reward_account_id = v_account.id AND idempotency_key = v_refund_key;

  IF FOUND THEN
    IF v_existing.entry_type <> 'reversal'
       OR v_existing.direction <> 'credit'
       OR v_existing.points <> v_redemption.points_cost
       OR v_existing.source_type IS DISTINCT FROM 'reward_redemption'
       OR v_existing.source_id IS DISTINCT FROM v_redemption.id THEN
      RAISE EXCEPTION 'Rewards refund idempotency record conflicts';
    END IF;
  ELSE
    IF v_account.points_balance > 9223372036854775807 - v_redemption.points_cost THEN
      RAISE EXCEPTION 'Rewards balance overflow during refund';
    END IF;
    v_new_balance := v_account.points_balance + v_redemption.points_cost;
    INSERT INTO public.reward_points_ledger(
      reward_account_id, user_id, entry_type, direction, points,
      balance_after, source_type, source_id, idempotency_key, description,
      expires_at, metadata
    ) VALUES (
      v_account.id, p_user_id, 'reversal', 'credit', v_redemption.points_cost,
      v_new_balance, 'reward_redemption', v_redemption.id, v_refund_key,
      'Rewario Rewards redemption cancellation refund', NULL,
      pg_catalog.jsonb_build_object('redemption_reference', v_redemption.redemption_reference)
    );
    UPDATE public.reward_accounts
    SET points_balance = v_new_balance,
        lifetime_points_redeemed = greatest(0, lifetime_points_redeemed - v_redemption.points_cost),
        updated_at = NOW()
    WHERE id = v_account.id;
  END IF;

  IF v_reservation.stock_reserved THEN
    SELECT * INTO v_item
    FROM public.reward_catalogue_items
    WHERE id = v_reservation.catalogue_item_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rewards catalogue item was not found during stock release';
    END IF;
    UPDATE public.reward_catalogue_items
    SET available_quantity = available_quantity + 1,
        item_status = CASE WHEN item_status = 'out_of_stock' THEN 'active' ELSE item_status END,
        updated_at = NOW()
    WHERE id = v_item.id;
  END IF;

  UPDATE public.reward_redemption_reservations
  SET reservation_status = 'released', released_at = NOW(), updated_at = NOW()
  WHERE id = v_reservation.id;

  UPDATE public.reward_redemptions
  SET redemption_status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
  WHERE id = v_redemption.id;

  INSERT INTO public.reward_redemption_events(
    redemption_id, event_type, actor_user_id, event_data
  ) VALUES (
    v_redemption.id, 'reservation_cancelled', p_user_id,
    pg_catalog.jsonb_build_object('points_refunded', v_redemption.points_cost::TEXT,
      'stock_restored', v_reservation.stock_reserved)
  );

  RETURN pg_catalog.jsonb_build_object(
    'redemption_id', v_redemption.id,
    'redemption_status', 'cancelled',
    'refunded', TRUE,
    'replayed', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_reward_redemption_atomic(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_reward_redemption_atomic(UUID, UUID, TEXT)
  TO service_role;
REVOKE ALL ON FUNCTION public.cancel_reward_redemption_atomic(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_reward_redemption_atomic(UUID, UUID)
  TO service_role;

COMMENT ON TABLE public.reward_redemption_reservations IS
  'Atomic one-unit inventory reservation records for Rewards redemptions. Stock is restored only by the transactional cancellation RPC.';
COMMENT ON TABLE public.reward_redemption_events IS
  'Append-only audit trail for Rewards reservation, fulfilment and reversal lifecycle.';
COMMENT ON FUNCTION public.reserve_reward_redemption_atomic(UUID, UUID, TEXT) IS
  'Service-role-only atomic Rewards points debit and catalogue stock reservation with per-user idempotency.';
COMMENT ON FUNCTION public.cancel_reward_redemption_atomic(UUID, UUID) IS
  'Service-role-only idempotent cancellation and points refund; releases inventory only before fulfilment begins.';

COMMIT;
