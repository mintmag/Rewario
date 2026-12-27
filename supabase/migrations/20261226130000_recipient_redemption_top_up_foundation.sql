-- REWARIO
-- STAGE 9.5 — RECIPIENT-APPROVED REDEMPTION SHORTFALL FOUNDATION
--
-- This migration creates the immutable quote/consent record needed for
-- recipient co-payment. It deliberately does NOT enable checkout, create
-- payment transactions, or change redemption fulfilment. Those remain
-- blocked until provider webhook reconciliation is implemented and tested.

BEGIN;

CREATE TABLE IF NOT EXISTS private.gift_redemption_top_up_controls (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton = TRUE),
  checkout_enabled BOOLEAN NOT NULL DEFAULT FALSE CHECK (checkout_enabled = FALSE),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

INSERT INTO private.gift_redemption_top_up_controls(singleton, checkout_enabled)
VALUES (TRUE, FALSE)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS private.gift_redemption_top_up_quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id UUID NOT NULL REFERENCES public.digital_gifts(id) ON DELETE RESTRICT,
  authorization_session_id UUID NOT NULL REFERENCES public.gift_access_sessions(id) ON DELETE RESTRICT,
  redemption_order_id UUID REFERENCES public.gift_redemption_orders(id) ON DELETE RESTRICT,
  payment_transaction_id UUID REFERENCES public.payment_transactions(id) ON DELETE RESTRICT,

  idempotency_key TEXT NOT NULL UNIQUE
    CHECK (pg_catalog.length(pg_catalog.btrim(idempotency_key)) BETWEEN 16 AND 200),

  currency_code CHAR(3) NOT NULL REFERENCES public.currencies(currency_code),
  item_price_minor BIGINT NOT NULL CHECK (item_price_minor > 0),
  gift_contribution_minor BIGINT NOT NULL CHECK (gift_contribution_minor > 0),
  shortfall_minor BIGINT NOT NULL CHECK (shortfall_minor > 0),

  -- Server-captured listing/product/merchant/variant/committed-price facts.
  -- Never place reveal PINs, redemption secrets, access tokens or payment
  -- credentials in this snapshot.
  item_snapshot JSONB NOT NULL
    CHECK (pg_catalog.jsonb_typeof(item_snapshot) = 'object'
       AND pg_catalog.octet_length(item_snapshot::TEXT) <= 12000),

  -- Exact wording and amounts shown to the recipient at the point of approval.
  approval_terms_snapshot JSONB
    CHECK (approval_terms_snapshot IS NULL OR
      (pg_catalog.jsonb_typeof(approval_terms_snapshot) = 'object'
       AND pg_catalog.octet_length(approval_terms_snapshot::TEXT) <= 6000)),

  approval_terms_sha256 TEXT
    CHECK (approval_terms_sha256 IS NULL OR approval_terms_sha256 ~ '^[a-f0-9]{64}$'),

  status TEXT NOT NULL DEFAULT 'quoted'
    CHECK (status IN (
      'quoted','approved','declined','expired','checkout_pending',
      'paid','payment_failed','cancelled','refunded'
    )),

  quoted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  recipient_approved_at TIMESTAMPTZ,
  recipient_declined_at TIMESTAMPTZ,
  payment_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),

  CONSTRAINT gift_redemption_top_up_amounts_reconcile
    CHECK (gift_contribution_minor + shortfall_minor = item_price_minor),

  CONSTRAINT gift_redemption_top_up_expiry_valid
    CHECK (expires_at > quoted_at),

  CONSTRAINT gift_redemption_top_up_approval_consistent
    CHECK (
      (status NOT IN ('approved','checkout_pending','paid','payment_failed','refunded')
        OR (recipient_approved_at IS NOT NULL
            AND approval_terms_snapshot IS NOT NULL
            AND approval_terms_sha256 IS NOT NULL))
      AND (status <> 'declined' OR recipient_declined_at IS NOT NULL)
      AND (status <> 'paid' OR payment_confirmed_at IS NOT NULL)
    ),

  CONSTRAINT gift_redemption_top_up_payment_link_consistent
    CHECK (
      (status NOT IN ('checkout_pending','paid','payment_failed','refunded')
        OR payment_transaction_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS gift_redemption_top_up_quotes_gift_idx
  ON private.gift_redemption_top_up_quotes(gift_id, created_at DESC);

CREATE INDEX IF NOT EXISTS gift_redemption_top_up_quotes_status_expiry_idx
  ON private.gift_redemption_top_up_quotes(status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS gift_redemption_top_up_quotes_payment_unique
  ON private.gift_redemption_top_up_quotes(payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;

REVOKE ALL ON TABLE private.gift_redemption_top_up_controls
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE private.gift_redemption_top_up_quotes
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE private.gift_redemption_top_up_quotes IS
'Private immutable-price quote and recipient-consent record for redemption shortfalls. No checkout is enabled by this foundation migration.';
COMMENT ON COLUMN private.gift_redemption_top_up_quotes.item_snapshot IS
'Server-verified item/listing/merchant/variant/committed-price snapshot captured when the shortfall is quoted.';
COMMENT ON COLUMN private.gift_redemption_top_up_quotes.approval_terms_snapshot IS
'Exact recipient-visible amount breakdown and consent wording accepted by the recipient; required before any future checkout.';
COMMENT ON TABLE private.gift_redemption_top_up_controls IS
'Fail-closed recipient top-up checkout switch. Checkout is permanently false in this foundation migration and cannot be enabled by ordinary application roles.';

DO $verification$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.gift_redemption_top_up_controls
    WHERE singleton = TRUE AND checkout_enabled = FALSE
  ) THEN
    RAISE EXCEPTION 'Recipient top-up checkout must remain disabled by default.';
  END IF;

  IF has_table_privilege('anon','private.gift_redemption_top_up_quotes','SELECT')
     OR has_table_privilege('authenticated','private.gift_redemption_top_up_quotes','SELECT')
     OR has_table_privilege('service_role','private.gift_redemption_top_up_quotes','SELECT')
  THEN
    RAISE EXCEPTION 'Recipient top-up quote records must remain inaccessible outside a future audited service boundary.';
  END IF;
END;
$verification$;

COMMIT;
