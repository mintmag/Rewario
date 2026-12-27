-- REWARIO
-- STAGE 9.5 — RECIPIENT TOP-UP PAYMENT IDENTITY CONTRACT
--
-- Extends the central payment ledger with a distinct recipient-funded
-- redemption shortfall purpose. This is schema groundwork only: it does not
-- create checkout, enable the feature, or change fulfilment/webhooks.

BEGIN;

ALTER TABLE public.payment_transactions
  DROP CONSTRAINT IF EXISTS payment_transaction_purpose_valid;

ALTER TABLE public.payment_transactions
  ADD CONSTRAINT payment_transaction_purpose_valid
  CHECK (payment_purpose IN (
    'credit_top_up',
    'gift_purchase',
    'surprise_purchase',
    'marketplace_purchase',
    'utility_purchase',
    'travel_purchase',
    'mobility_purchase',
    'corporate_purchase',
    'redemption_top_up',
    'other'
  ));

ALTER TABLE public.payment_transactions
  DROP CONSTRAINT IF EXISTS payment_related_entity_type_valid;

ALTER TABLE public.payment_transactions
  ADD CONSTRAINT payment_related_entity_type_valid
  CHECK (
    related_entity_type IS NULL
    OR related_entity_type IN (
      'gift',
      'surprise_order',
      'marketplace_order',
      'utility_purchase',
      'travel_booking',
      'mobility_booking',
      'corporate_order',
      'credit_account',
      'gift_redemption_top_up',
      'other'
    )
  );

ALTER TABLE private.gift_redemption_top_up_quotes
  ADD COLUMN IF NOT EXISTS recipient_user_id UUID
    REFERENCES auth.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS recipient_approved_user_id UUID
    REFERENCES auth.users(id) ON DELETE RESTRICT;

ALTER TABLE private.gift_redemption_top_up_quotes
  DROP CONSTRAINT IF EXISTS gift_redemption_top_up_approval_consistent;

ALTER TABLE private.gift_redemption_top_up_quotes
  ADD CONSTRAINT gift_redemption_top_up_approval_consistent
  CHECK (
    (
      status NOT IN ('approved','checkout_pending','paid','payment_failed','refunded')
      OR (
        recipient_user_id IS NOT NULL
        AND recipient_approved_user_id = recipient_user_id
        AND recipient_approved_at IS NOT NULL
        AND approval_terms_snapshot IS NOT NULL
        AND approval_terms_sha256 IS NOT NULL
      )
    )
    AND (status <> 'declined' OR recipient_declined_at IS NOT NULL)
    AND (status <> 'paid' OR payment_confirmed_at IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS gift_redemption_top_up_quotes_recipient_idx
  ON private.gift_redemption_top_up_quotes(recipient_user_id, created_at DESC)
  WHERE recipient_user_id IS NOT NULL;

COMMENT ON COLUMN private.gift_redemption_top_up_quotes.recipient_user_id IS
'Authenticated Rewario recipient identity bound to a future top-up payment. Guest recipients may continue with gift-covered redemptions but cannot enter the additional-payment flow.';
COMMENT ON COLUMN private.gift_redemption_top_up_quotes.recipient_approved_user_id IS
'Authenticated user who explicitly approved the exact immutable shortfall terms. Must match recipient_user_id.';

DO $verification$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.payment_transactions'::regclass
      AND conname = 'payment_transaction_purpose_valid'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.payment_transactions'::regclass
      AND conname = 'payment_related_entity_type_valid'
  ) THEN
    RAISE EXCEPTION 'Recipient top-up payment identity constraints were not installed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'private.gift_redemption_top_up_quotes'::regclass
      AND conname = 'gift_redemption_top_up_approval_consistent'
  ) THEN
    RAISE EXCEPTION 'Authenticated recipient approval binding is missing.';
  END IF;
END;
$verification$;

COMMIT;
