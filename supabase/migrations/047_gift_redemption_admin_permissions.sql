BEGIN;

-- Add country and human-operator audit fields to each redemption order.
ALTER TABLE public.gift_redemption_orders
ADD COLUMN IF NOT EXISTS country_code CHAR(2) NOT NULL DEFAULT 'NG';
ALTER TABLE public.gift_redemption_orders
ADD COLUMN IF NOT EXISTS fulfilled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.gift_redemption_orders
ADD COLUMN IF NOT EXISTS released_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.gift_redemption_orders'::regclass
      AND conname='gift_redemption_orders_country_code_valid'
  ) THEN
    ALTER TABLE public.gift_redemption_orders
    ADD CONSTRAINT gift_redemption_orders_country_code_valid
    CHECK (country_code ~ '^[A-Z]{2}$');
  END IF;
END;
$constraint$;

CREATE INDEX IF NOT EXISTS gift_redemption_orders_country_status_idx
ON public.gift_redemption_orders(country_code,status,created_at DESC);

-- Snapshot the country from the selected redemption option, not the caller.
CREATE OR REPLACE FUNCTION public.set_gift_redemption_order_country()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_country_code CHAR(2);
BEGIN
  SELECT country_code INTO v_country_code
  FROM public.gift_redemption_options
  WHERE id = NEW.option_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Redemption option does not exist.';
  END IF;

  NEW.country_code := v_country_code;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS gift_redemption_order_country_snapshot
ON public.gift_redemption_orders;

CREATE TRIGGER gift_redemption_order_country_snapshot
BEFORE INSERT OR UPDATE OF option_id, country_code ON public.gift_redemption_orders
FOR EACH ROW
EXECUTE FUNCTION public.set_gift_redemption_order_country();

-- Introduce a dedicated permission. No user is assigned a role here.
INSERT INTO public.permissions(permission_key,description)
VALUES (
  'manage_gift_redemptions',
  'Review, fulfil, fail or cancel gift redemption orders within an authorised country scope.'
)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key,permission_key)
VALUES
  ('super_admin','manage_gift_redemptions'),
  ('fulfilment_manager','manage_gift_redemptions')
ON CONFLICT (role_key,permission_key) DO NOTHING;

-- Replace the previous RPC signatures with actor-aware variants.
DROP FUNCTION IF EXISTS public.fulfill_gift_redemption_order(UUID,TEXT);
DROP FUNCTION IF EXISTS public.release_gift_redemption_order(UUID,TEXT,TEXT);

CREATE OR REPLACE FUNCTION public.fulfill_gift_redemption_order(
    p_order_id UUID,
    p_provider_reference TEXT DEFAULT NULL,
    p_actor_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_order public.gift_redemption_orders%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_entry public.gift_value_ledger_entries%ROWTYPE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_order_id IS NULL OR (p_provider_reference IS NOT NULL AND pg_catalog.length(p_provider_reference) > 200) THEN
        RAISE EXCEPTION 'Redemption order or provider reference is invalid';
    END IF;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Redemption order does not exist';
    END IF;

    SELECT * INTO v_gift
    FROM public.digital_gifts
    WHERE id = v_order.gift_id
    FOR UPDATE;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF v_order.status = 'fulfilled' THEN
        RETURN pg_catalog.jsonb_build_object(
            'order_id', v_order.id,
            'status', v_order.status,
            'ledger_entry_id', v_order.ledger_entry_id,
            'replayed', TRUE
        );
    END IF;

    IF v_order.status NOT IN ('pending','processing') THEN
        RAISE EXCEPTION 'Redemption order cannot be fulfilled from its current status';
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE gift_id = v_order.gift_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_account.reserved_balance_minor < v_order.amount_minor
       OR v_account.balance_minor < v_order.amount_minor
    THEN
        RAISE EXCEPTION 'Reserved gift value is inconsistent; fulfilment is blocked';
    END IF;

    UPDATE public.gift_value_accounts
    SET reserved_balance_minor = reserved_balance_minor - v_order.amount_minor,
        updated_at = v_now
    WHERE id = v_account.id;

    v_entry := public.post_gift_value_ledger_entry(
        v_account.id,
        v_order.gift_id,
        'redemption',
        'debit',
        v_order.amount_minor,
        'gift-redemption-fulfill:' || v_order.id::TEXT,
        'gift_redemption_order',
        v_order.id,
        'Gift redemption order fulfilled.',
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'option_code', v_order.option_code_snapshot,
            'redemption_type', v_order.redemption_type_snapshot
        ),
        NULL
    );

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE id = v_account.id;

    UPDATE public.gift_redemption_orders
    SET status = 'fulfilled',
        ledger_entry_id = v_entry.id,
        provider_reference = p_provider_reference,
        fulfilled_by = p_actor_user_id,
        fulfilled_at = v_now,
        updated_at = v_now
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    IF v_account.balance_minor = 0 AND v_account.reserved_balance_minor = 0
       AND v_gift.status IN ('opened','partially_redeemed')
    THEN
        UPDATE public.digital_gifts
        SET status = 'redeemed',
            updated_at = v_now
        WHERE id = v_gift.id;
    ELSIF v_gift.status = 'opened' THEN
        UPDATE public.digital_gifts
        SET status = 'partially_redeemed',
            updated_at = v_now
        WHERE id = v_gift.id;
    END IF;

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, actor_user_id, event_visibility, event_source,
        description, metadata
    )
    VALUES (
        v_order.gift_id, 'gift_redemption_fulfilled',
        CASE WHEN p_actor_user_id IS NULL THEN 'system' ELSE 'admin' END,
        p_actor_user_id,
        'sender_and_recipient',
        CASE WHEN p_actor_user_id IS NULL THEN 'edge_function' ELSE 'admin_app' END,
        'A recipient gift redemption order was fulfilled.',
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'ledger_entry_id', v_entry.id,
            'amount_minor', v_order.amount_minor::TEXT
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'order_id', v_order.id,
        'status', v_order.status,
        'ledger_entry_id', v_entry.id,
        'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
        'replayed', FALSE
    );
END;
$function$;


-- ------------------------------------------------------------
-- 7. RELEASE A FAILED OR CANCELLED REDEMPTION RESERVATION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.release_gift_redemption_order(
    p_order_id UUID,
    p_target_status TEXT,
    p_reason TEXT,
    p_actor_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_order public.gift_redemption_orders%ROWTYPE;
    v_account public.gift_value_accounts%ROWTYPE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_order_id IS NULL
       OR p_target_status IS NULL
       OR p_target_status NOT IN ('failed','cancelled')
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 500
    THEN
        RAISE EXCEPTION 'Redemption release request is invalid';
    END IF;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Redemption order does not exist';
    END IF;

    SELECT * INTO v_gift
    FROM public.digital_gifts
    WHERE id = v_order.gift_id
    FOR UPDATE;

    SELECT * INTO v_order
    FROM public.gift_redemption_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF v_order.status = p_target_status THEN
        SELECT * INTO v_account
        FROM public.gift_value_accounts
        WHERE gift_id = v_order.gift_id;
        RETURN pg_catalog.jsonb_build_object(
            'order_id', v_order.id,
            'status', v_order.status,
            'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
            'replayed', TRUE
        );
    END IF;

    IF v_order.status NOT IN ('pending','processing') THEN
        RAISE EXCEPTION 'Redemption order cannot be released from its current status';
    END IF;

    SELECT * INTO v_account
    FROM public.gift_value_accounts
    WHERE gift_id = v_order.gift_id
    FOR UPDATE;

    IF NOT FOUND OR v_account.reserved_balance_minor < v_order.amount_minor THEN
        RAISE EXCEPTION 'Redemption reservation is inconsistent; release is blocked';
    END IF;

    UPDATE public.gift_value_accounts
    SET reserved_balance_minor = reserved_balance_minor - v_order.amount_minor,
        updated_at = v_now
    WHERE id = v_account.id
    RETURNING * INTO v_account;

    UPDATE public.digital_gifts
    SET remaining_value_minor = v_account.balance_minor - v_account.reserved_balance_minor,
        updated_at = v_now
    WHERE id = v_order.gift_id;

    UPDATE public.gift_redemption_orders
    SET status = p_target_status,
        failure_reason = p_reason,
        failed_at = CASE WHEN p_target_status = 'failed' THEN v_now ELSE failed_at END,
        cancelled_at = CASE WHEN p_target_status = 'cancelled' THEN v_now ELSE cancelled_at END,
        released_by = p_actor_user_id,
        updated_at = v_now
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, actor_user_id, event_visibility, event_source,
        description, metadata
    )
    VALUES (
        v_order.gift_id,
        CASE WHEN p_target_status = 'failed' THEN 'gift_redemption_failed' ELSE 'gift_redemption_cancelled' END,
        CASE WHEN p_actor_user_id IS NULL THEN 'system' ELSE 'admin' END,
        p_actor_user_id,
        'sender_and_recipient',
        CASE WHEN p_actor_user_id IS NULL THEN 'edge_function' ELSE 'admin_app' END,
        CASE WHEN p_target_status = 'failed' THEN 'A gift redemption request failed and its reserved value was released.'
             ELSE 'A gift redemption request was cancelled and its reserved value was released.' END,
        pg_catalog.jsonb_build_object(
            'redemption_order_id', v_order.id,
            'amount_minor', v_order.amount_minor::TEXT,
            'reason', p_reason
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'order_id', v_order.id,
        'status', v_order.status,
        'available_value_minor', (v_account.balance_minor - v_account.reserved_balance_minor)::TEXT,
        'replayed', FALSE
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT,UUID)
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_gift_redemption_order(UUID,TEXT,TEXT,UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT,UUID)
TO service_role;
GRANT EXECUTE ON FUNCTION public.release_gift_redemption_order(UUID,TEXT,TEXT,UUID)
TO service_role;

DO $verification$
BEGIN
  IF pg_catalog.has_function_privilege('anon','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('anon','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.fulfill_gift_redemption_order(uuid,text,uuid)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.release_gift_redemption_order(uuid,text,text,uuid)','EXECUTE')
  THEN
    RAISE EXCEPTION 'Migration 047 verification failed: actor-aware redemption operations are not service-role-only.';
  END IF;
END;
$verification$;

COMMENT ON COLUMN public.gift_redemption_orders.country_code IS
'Country scope snapshot derived from the selected enabled redemption option.';
COMMENT ON COLUMN public.gift_redemption_orders.fulfilled_by IS
'Verified administrative user who confirmed fulfilment; NULL when a trusted background worker performed it.';
COMMENT ON COLUMN public.gift_redemption_orders.released_by IS
'Verified administrative user who failed or cancelled the request; NULL when a trusted background worker performed it.';

COMMIT;
