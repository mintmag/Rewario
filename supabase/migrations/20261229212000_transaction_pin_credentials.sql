-- Rewario transaction PIN credential foundation.
-- No wallet debit or payment path is changed by this migration.
BEGIN;

CREATE TABLE IF NOT EXISTS public.transaction_pin_credentials (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  pin_salt TEXT NOT NULL CHECK (pin_salt ~ '^[a-f0-9]{32}$'),
  pin_hash TEXT NOT NULL CHECK (pin_hash ~ '^[a-f0-9]{64}$'),
  hash_iterations INTEGER NOT NULL DEFAULT 310000 CHECK (hash_iterations BETWEEN 200000 AND 600000),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  locked_until TIMESTAMPTZ,
  credential_version INTEGER NOT NULL DEFAULT 1 CHECK (credential_version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_verified_at TIMESTAMPTZ
);

ALTER TABLE public.transaction_pin_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_pin_credentials FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.transaction_pin_credentials TO service_role;

CREATE TABLE IF NOT EXISTS public.transaction_pin_security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'pin_created','pin_changed','pin_change_rejected','pin_verification_failed',
    'pin_locked','pin_lock_expired','pin_recovery_started'
  )),
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(metadata) = 'object'
    AND NOT (metadata ?| ARRAY['pin','password','secret','token','hash','salt'])
  )
);
CREATE INDEX IF NOT EXISTS transaction_pin_security_events_user_created_idx
  ON public.transaction_pin_security_events(user_id, created_at DESC);
ALTER TABLE public.transaction_pin_security_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_pin_security_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT, SELECT ON TABLE public.transaction_pin_security_events TO service_role;

CREATE OR REPLACE FUNCTION public.begin_transaction_pin_verification(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row public.transaction_pin_credentials%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN RAISE EXCEPTION 'Invalid transaction PIN request.'; END IF;
  SELECT * INTO v_row
  FROM public.transaction_pin_credentials
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('exists',false,'allowed',false);
  END IF;

  IF v_row.locked_until IS NOT NULL AND v_row.locked_until > now() THEN
    RETURN jsonb_build_object('exists',true,'allowed',false,'locked_until',v_row.locked_until);
  END IF;

  IF v_row.locked_until IS NOT NULL AND v_row.locked_until <= now() THEN
    UPDATE public.transaction_pin_credentials
    SET failed_attempts = 0, locked_until = NULL, updated_at = now()
    WHERE user_id = p_user_id;
  END IF;

  UPDATE public.transaction_pin_credentials
  SET failed_attempts = LEAST(failed_attempts + 1, 5), updated_at = now()
  WHERE user_id = p_user_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'exists',true,'allowed',true,'salt',v_row.pin_salt,
    'hash',v_row.pin_hash,'iterations',v_row.hash_iterations,
    'credential_version',v_row.credential_version,
    'attempt_number',v_row.failed_attempts
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.finish_transaction_pin_verification(
  p_user_id UUID,
  p_success BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row public.transaction_pin_credentials%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_success IS NULL THEN
    RAISE EXCEPTION 'Invalid transaction PIN verification result.';
  END IF;

  SELECT * INTO v_row
  FROM public.transaction_pin_credentials
  WHERE user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false); END IF;

  IF p_success THEN
    UPDATE public.transaction_pin_credentials
    SET failed_attempts = 0, locked_until = NULL,
        last_verified_at = now(), updated_at = now()
    WHERE user_id = p_user_id;
    RETURN jsonb_build_object('success',true);
  END IF;

  UPDATE public.transaction_pin_credentials
  SET locked_until = CASE WHEN failed_attempts >= 5 THEN now() + interval '15 minutes' ELSE locked_until END,
      updated_at = now()
  WHERE user_id = p_user_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'success',false,
    'locked',v_row.locked_until IS NOT NULL AND v_row.locked_until > now(),
    'locked_until',v_row.locked_until
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_transaction_pin(
  p_user_id UUID,
  p_pin_salt TEXT,
  p_pin_hash TEXT,
  p_hash_iterations INTEGER,
  p_expected_version INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row public.transaction_pin_credentials%ROWTYPE;
BEGIN
  IF p_user_id IS NULL
    OR p_pin_salt !~ '^[a-f0-9]{32}$'
    OR p_pin_hash !~ '^[a-f0-9]{64}$'
    OR p_hash_iterations NOT BETWEEN 200000 AND 600000 THEN
    RAISE EXCEPTION 'Invalid transaction PIN credential.';
  END IF;

  IF p_expected_version IS NULL THEN
    INSERT INTO public.transaction_pin_credentials(user_id,pin_salt,pin_hash,hash_iterations)
    VALUES (p_user_id,p_pin_salt,p_pin_hash,p_hash_iterations)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RETURN jsonb_build_object('saved',false,'reason','already_configured'); END IF;
    INSERT INTO public.transaction_pin_security_events(user_id,event_type)
    VALUES (p_user_id,'pin_created');
  ELSE
    UPDATE public.transaction_pin_credentials
    SET pin_salt = p_pin_salt,
        pin_hash = p_pin_hash,
        hash_iterations = p_hash_iterations,
        failed_attempts = 0,
        locked_until = NULL,
        credential_version = credential_version + 1,
        updated_at = now()
    WHERE user_id = p_user_id
      AND credential_version = p_expected_version
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RETURN jsonb_build_object('saved',false,'reason','version_conflict'); END IF;
    INSERT INTO public.transaction_pin_security_events(user_id,event_type)
    VALUES (p_user_id,'pin_changed');
  END IF;

  RETURN jsonb_build_object('saved',true,'credential_version',v_row.credential_version);
END;
$function$;

REVOKE ALL ON FUNCTION public.begin_transaction_pin_verification(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_transaction_pin_verification(UUID,BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_transaction_pin(UUID,TEXT,TEXT,INTEGER,INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_transaction_pin_verification(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_transaction_pin_verification(UUID,BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_transaction_pin(UUID,TEXT,TEXT,INTEGER,INTEGER) TO service_role;

COMMIT;
