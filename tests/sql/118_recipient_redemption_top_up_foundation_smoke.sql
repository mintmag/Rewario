-- Rewario recipient top-up foundation smoke test.
DO $test$
DECLARE
  v_control BOOLEAN;
BEGIN
  IF to_regclass('private.gift_redemption_top_up_quotes') IS NULL THEN
    RAISE EXCEPTION 'Private recipient top-up quote table is missing.';
  END IF;
  IF to_regclass('private.gift_redemption_top_up_controls') IS NULL THEN
    RAISE EXCEPTION 'Recipient top-up fail-closed controls table is missing.';
  END IF;

  SELECT checkout_enabled INTO v_control
  FROM private.gift_redemption_top_up_controls
  WHERE singleton = TRUE;

  IF v_control IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Recipient co-payment checkout must remain disabled until verified webhook support is complete.';
  END IF;

  IF has_table_privilege('anon','private.gift_redemption_top_up_quotes','SELECT')
     OR has_table_privilege('authenticated','private.gift_redemption_top_up_quotes','SELECT')
     OR has_table_privilege('service_role','private.gift_redemption_top_up_quotes','SELECT')
  THEN
    RAISE EXCEPTION 'Top-up quote table must not be directly readable by API roles.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='private.gift_redemption_top_up_quotes'::regclass
      AND conname='gift_redemption_top_up_amounts_reconcile'
  ) THEN
    RAISE EXCEPTION 'Item price, gift contribution and shortfall reconciliation constraint is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='private.gift_redemption_top_up_quotes'::regclass
      AND conname='gift_redemption_top_up_approval_consistent'
  ) THEN
    RAISE EXCEPTION 'Recipient approval/terms consistency constraint is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='private.gift_redemption_top_up_quotes'::regclass
      AND conname='gift_redemption_top_up_payment_link_consistent'
  ) THEN
    RAISE EXCEPTION 'Checkout state must require a linked payment transaction.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.payment_transactions'::regclass
      AND conname='payment_transaction_purpose_valid'
      AND pg_get_constraintdef(oid) LIKE '%redemption_top_up%'
  ) THEN
    RAISE EXCEPTION 'Central payment ledger does not recognise the dedicated redemption_top_up purpose.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.payment_transactions'::regclass
      AND conname='payment_related_entity_type_valid'
      AND pg_get_constraintdef(oid) LIKE '%gift_redemption_top_up%'
  ) THEN
    RAISE EXCEPTION 'Central payment ledger does not recognise the redemption top-up quote entity.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='private'
      AND table_name='gift_redemption_top_up_quotes'
      AND column_name='recipient_user_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='private'
      AND table_name='gift_redemption_top_up_quotes'
      AND column_name='recipient_approved_user_id'
  ) THEN
    RAISE EXCEPTION 'Top-up approval must be bound to an authenticated recipient identity.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='private.gift_redemption_top_up_quotes'::regclass
      AND conname='gift_redemption_top_up_approval_consistent'
      AND pg_get_constraintdef(oid) LIKE '%recipient_approved_user_id%'
  ) THEN
    RAISE EXCEPTION 'Top-up approval constraint does not bind approval to the recipient account.';
  END IF;
END;
$test$;

-- Any linked shortfall quote must be paid by the exact authenticated recipient
-- before the trusted fulfilment RPC can debit the gift contribution.
DO $test$
DECLARE
  v_definition TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid)
    INTO v_definition
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'fulfill_gift_redemption_order'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid) =
       'p_order_id uuid, p_provider_reference text';
  IF v_definition IS NULL
     OR v_definition NOT LIKE '%Recipient top-up payment is not verified%'
     OR v_definition NOT LIKE '%p.payment_purpose <> ''redemption_top_up''%'
     OR v_definition NOT LIKE '%p.user_id <> q.recipient_user_id%'
     OR v_definition NOT LIKE '%p.amount_minor <> q.shortfall_minor%'
  THEN
    RAISE EXCEPTION 'Recipient top-up payment gate is missing from trusted fulfilment.';
  END IF;
END;
$test$;
