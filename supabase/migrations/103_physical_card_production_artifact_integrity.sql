-- REWARIO — MIGRATION 103
-- Re-read private production PDF bytes and quarantine digest mismatches.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES ('verify_physical_card_production_artifacts',
  'Verify stored physical-card production PDF bytes against their registered SHA-256 digest.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('fulfilment_manager', 'verify_physical_card_production_artifacts')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_print_production_artifact_integrity_state (
  artifact_id uuid PRIMARY KEY
    REFERENCES public.surprise_print_production_artifacts(id) ON DELETE RESTRICT,
  integrity_status text NOT NULL CHECK (integrity_status IN ('verified','quarantined')),
  last_expected_sha256 text NOT NULL CHECK (last_expected_sha256 ~ '^[a-f0-9]{64}$'),
  last_observed_sha256 text NOT NULL CHECK (last_observed_sha256 ~ '^[a-f0-9]{64}$'),
  last_outcome text NOT NULL CHECK (last_outcome IN ('match','mismatch')),
  last_checked_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  last_checked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT surprise_print_artifact_integrity_status_consistency
    CHECK ((integrity_status = 'verified' AND last_outcome = 'match')
      OR integrity_status = 'quarantined')
);

CREATE TABLE IF NOT EXISTS public.surprise_print_production_artifact_integrity_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL
    REFERENCES public.surprise_print_production_artifacts(id) ON DELETE RESTRICT,
  staff_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  observed_sha256 text NOT NULL CHECK (observed_sha256 ~ '^[a-f0-9]{64}$'),
  outcome text NOT NULL CHECK (outcome IN ('match','mismatch')),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS surprise_print_artifact_integrity_events_artifact_idx
  ON public.surprise_print_production_artifact_integrity_events(artifact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS surprise_print_artifact_integrity_events_staff_idx
  ON public.surprise_print_production_artifact_integrity_events(staff_user_id, created_at DESC);

ALTER TABLE public.surprise_print_production_artifact_integrity_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_print_production_artifact_integrity_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_production_artifact_integrity_state
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.surprise_print_production_artifact_integrity_events
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_physical_card_production_artifact_integrity_check(
  p_staff_user_id uuid,
  p_artifact_id uuid,
  p_observed_sha256 text,
  p_request_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_artifact public.surprise_print_production_artifacts%ROWTYPE;
  v_allowed boolean := false;
  v_matches boolean;
  v_status text;
BEGIN
  IF p_staff_user_id IS NULL OR p_artifact_id IS NULL
    OR p_observed_sha256 IS NULL OR p_observed_sha256 !~ '^[a-f0-9]{64}$'
    OR p_request_id IS NULL OR length(p_request_id) NOT BETWEEN 8 AND 128
  THEN RAISE EXCEPTION 'Invalid production artifact integrity request.' USING ERRCODE = '22023'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_staff_user_id
      AND ur.role_key = 'super_admin'
      AND ur.scope_type = 'global' AND ur.scope_id = '*'
  ) OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_key = ur.role_key
    WHERE ur.user_id = p_staff_user_id
      AND ur.scope_type = 'global' AND ur.scope_id = '*'
      AND rp.permission_key = 'verify_physical_card_production_artifacts'
  ) OR EXISTS (
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id = p_staff_user_id
      AND up.permission_key = 'verify_physical_card_production_artifacts'
      AND up.scope_type = 'global' AND up.scope_id = '*'
      AND (up.expires_at IS NULL OR up.expires_at > pg_catalog.clock_timestamp())
  ) INTO v_allowed;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Not authorised to verify production artifact integrity.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_artifact
  FROM public.surprise_print_production_artifacts
  WHERE id = p_artifact_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production artifact not found.' USING ERRCODE = 'P0002'; END IF;

  v_matches := v_artifact.pdf_sha256 = p_observed_sha256;
  INSERT INTO public.surprise_print_production_artifact_integrity_events(
    artifact_id, staff_user_id, expected_sha256, observed_sha256, outcome, request_id
  ) VALUES (
    v_artifact.id, p_staff_user_id, v_artifact.pdf_sha256, p_observed_sha256,
    CASE WHEN v_matches THEN 'match' ELSE 'mismatch' END, p_request_id
  );

  INSERT INTO public.surprise_print_production_artifact_integrity_state(
    artifact_id, integrity_status, last_expected_sha256, last_observed_sha256,
    last_outcome, last_checked_by, last_checked_at
  ) VALUES (
    v_artifact.id, CASE WHEN v_matches THEN 'verified' ELSE 'quarantined' END,
    v_artifact.pdf_sha256, p_observed_sha256,
    CASE WHEN v_matches THEN 'match' ELSE 'mismatch' END,
    p_staff_user_id, pg_catalog.clock_timestamp()
  )
  ON CONFLICT (artifact_id) DO UPDATE SET
    integrity_status = CASE
      WHEN public.surprise_print_production_artifact_integrity_state.integrity_status = 'quarantined'
        OR EXCLUDED.integrity_status = 'quarantined' THEN 'quarantined'
      ELSE 'verified' END,
    last_expected_sha256 = EXCLUDED.last_expected_sha256,
    last_observed_sha256 = EXCLUDED.last_observed_sha256,
    last_outcome = EXCLUDED.last_outcome,
    last_checked_by = EXCLUDED.last_checked_by,
    last_checked_at = EXCLUDED.last_checked_at;

  SELECT integrity_status INTO v_status
  FROM public.surprise_print_production_artifact_integrity_state
  WHERE artifact_id = v_artifact.id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id', v_artifact.id,
    'integrity_status', v_status,
    'digest_match', v_matches,
    'expected_sha256', v_artifact.pdf_sha256,
    'observed_sha256', p_observed_sha256,
    'checked_at', pg_catalog.clock_timestamp(),
    'print_dispatch_enabled', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_physical_card_production_artifact_integrity_check(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_physical_card_production_artifact_integrity_check(uuid,uuid,text,text)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifact_integrity_state IS
'Private latest integrity state for production PDFs. A quarantined artifact remains quarantined; a matching later read does not automatically clear quarantine.';
COMMENT ON TABLE public.surprise_print_production_artifact_integrity_events IS
'Append-only staff audit of SHA-256 re-verification against actual bytes read from private production storage.';

COMMIT;
