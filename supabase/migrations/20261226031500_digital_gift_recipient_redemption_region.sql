-- Capture the recipient's intended digital redemption region.
-- The location is a coverage hint, not a physical-delivery address.
ALTER TABLE public.digital_gifts
  ADD COLUMN IF NOT EXISTS recipient_country_code CHAR(2) NOT NULL DEFAULT 'NG',
  ADD COLUMN IF NOT EXISTS recipient_state_code TEXT,
  ADD COLUMN IF NOT EXISTS recipient_city TEXT,
  ADD COLUMN IF NOT EXISTS recipient_location_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB;

CREATE INDEX IF NOT EXISTS digital_gifts_recipient_region_idx
ON public.digital_gifts(recipient_country_code, recipient_state_code);

COMMENT ON COLUMN public.digital_gifts.recipient_location_snapshot IS
'Canonical recipient redemption region captured at gift creation. Digital gifts remain redeemable at any eligible participating merchant location in the network; this snapshot is used for initial coverage validation and recipient guidance.';
