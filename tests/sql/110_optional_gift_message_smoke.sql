-- Regression check for migration 110: written gift messages are optional.
DO $$
DECLARE
  nullable_flag TEXT;
  constraint_definition TEXT;
BEGIN
  SELECT is_nullable
    INTO nullable_flag
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'digital_gifts'
     AND column_name = 'sender_message';

  IF nullable_flag IS DISTINCT FROM 'YES' THEN
    RAISE EXCEPTION 'digital_gifts.sender_message must allow NULL';
  END IF;

  SELECT pg_get_constraintdef(oid)
    INTO constraint_definition
    FROM pg_constraint
   WHERE conrelid = 'public.digital_gifts'::regclass
     AND conname = 'digital_gift_message_length_valid';

  IF constraint_definition IS NULL
     OR position('sender_message IS NULL' IN upper(constraint_definition)) = 0 THEN
    RAISE EXCEPTION 'digital_gift_message_length_valid must permit NULL messages';
  END IF;
END;
$$;
