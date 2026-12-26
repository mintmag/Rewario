-- REWARIO
-- STAGE 9.5 — RECIPIENT TOP-UP FULFILMENT PAYMENT GATE
--
-- Preserve the existing gift-ledger fulfilment contract while ensuring that
-- any redemption order linked to a shortfall quote cannot be fulfilled until
-- the exact recipient-owned payment is verified and reconciled.

BEGIN;

CREATE OR REPLACE FUNCTION public.fulfill_gift_redemption_order(
    p_order_id UUID,
    p_provider_reference TEXT DEFAULT NULL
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

    -- A shortfall-bearing redemption is blocked until the linked recipient
    -- top-up has been confirmed by a trusted payment webhook. A quote alone,
    -- a browser return URL, or an approved consent record is never sufficient.
    IF EXISTS (
        SELECT 1
        FROM private.gift_redemption_top_up_quotes AS q
        LEFT JOIN public.payment_transactions AS p
          ON p.id = q.payment_transaction_id
        WHERE q.redemption_order_id = v_order.id
          AND (
            q.status <> 'paid'
            OR q.payment_confirmed_at IS NULL
            OR q.payment_transaction_id IS NULL
            OR p.id IS NULL
            OR p.payment_purpose <> 'redemption_top_up'
            OR p.related_entity_type <> 'gift_redemption_top_up'
            OR p.related_entity_id <> q.id
            OR p.user_id <> q.recipient_user_id
            OR p.status <> 'succeeded'
            OR p.amount_minor <> q.shortfall_minor
            OR p.currency_code <> q.currency_code
          )
    ) THEN
        RAISE EXCEPTION 'Recipient top-up payment is not verified; redemption fulfilment is blocked';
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
        gift_id, event_type, actor_type, event_visibility, event_source,
        description, metadata
    )
    VALUES (
        v_order.gift_id, 'gift_redemption_fulfilled', 'system',
        'sender_and_recipient', 'edge_function',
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


-- Reassert the service-role-only execution boundary after replacing the function.
REVOKE ALL ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT)
TO service_role;

COMMENT ON FUNCTION public.fulfill_gift_redemption_order(UUID,TEXT) IS
'Confirms trusted fulfilment and debits reserved gift value. Any linked recipient shortfall quote must first be paid by the authenticated recipient and reconciled to a succeeded redemption_top_up ledger transaction by a trusted webhook.';

DO $verification$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'fulfill_gift_redemption_order'
      AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_order_id uuid, p_provider_reference text'
      AND pg_catalog.pg_get_functiondef(p.oid) LIKE '%Recipient top-up payment is not verified%'
  ) THEN
    RAISE EXCEPTION 'Recipient top-up fulfilment payment gate was not installed.';
  END IF;
END;
$verification$;

COMMIT;
