-- REWARIO — MIGRATION 110
-- Allow senders to create a digital gift without a written message.
-- Message Studio and the sender's own words remain optional enhancements.
BEGIN;

ALTER TABLE public.digital_gifts
  ALTER COLUMN sender_message DROP NOT NULL;

ALTER TABLE public.digital_gifts
  DROP CONSTRAINT IF EXISTS digital_gift_message_length_valid;

ALTER TABLE public.digital_gifts
  ADD CONSTRAINT digital_gift_message_length_valid
  CHECK (
    sender_message IS NULL
    OR char_length(sender_message) BETWEEN 0 AND 10000
  );

COMMENT ON COLUMN public.digital_gifts.sender_message IS
  'Optional sender-authored message. NULL means the sender chose to send the gift without a written message.';

COMMIT;
