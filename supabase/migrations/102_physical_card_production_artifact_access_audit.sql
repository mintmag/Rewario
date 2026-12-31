-- REWARIO — MIGRATION 102
-- Staff-authorised, audited metadata inspection for private production PDFs.
BEGIN;

INSERT INTO public.permissions (permission_key, description)
VALUES ('view_physical_card_production_artifacts',
  'Inspect metadata for private, approved physical-card production artifacts.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions (role_key, permission_key)
VALUES ('fulfilment_manager', 'view_physical_card_production_artifacts')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_print_production_artifact_access_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL REFERENCES public.surprise_print_production_artifacts(id) ON DELETE RESTRICT,
  staff_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action = 'metadata_viewed'),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS surprise_print_artifact_access_events_artifact_idx
  ON public.surprise_print_production_artifact_access_events(artifact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS surprise_print_artifact_access_events_staff_idx
  ON public.surprise_print_production_artifact_access_events(staff_user_id, created_at DESC);

ALTER TABLE public.surprise_print_production_artifact_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_production_artifact_access_events
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.inspect_physical_card_production_artifact(
  p_staff_user_id uuid,
  p_artifact_id uuid,
  p_request_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_artifact public.surprise_print_production_artifacts%ROWTYPE;
  v_allowed boolean := false;
  v_result jsonb;
BEGIN
  IF p_staff_user_id IS NULL OR p_artifact_id IS NULL
    OR p_request_id IS NULL OR length(p_request_id) NOT BETWEEN 8 AND 128
  THEN RAISE EXCEPTION 'Invalid artifact inspection request.' USING ERRCODE = '22023'; END IF;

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
      AND rp.permission_key = 'view_physical_card_production_artifacts'
  ) OR EXISTS (
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id = p_staff_user_id
      AND up.permission_key = 'view_physical_card_production_artifacts'
      AND up.scope_type = 'global' AND up.scope_id = '*'
      AND (up.expires_at IS NULL OR up.expires_at > pg_catalog.clock_timestamp())
  ) INTO v_allowed;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Not authorised to inspect production artifacts.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_artifact
  FROM public.surprise_print_production_artifacts
  WHERE id = p_artifact_id
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production artifact not found.' USING ERRCODE = 'P0002'; END IF;

  INSERT INTO public.surprise_print_production_artifact_access_events
    (artifact_id, staff_user_id, action, request_id)
  VALUES (v_artifact.id, p_staff_user_id, 'metadata_viewed', p_request_id);

  v_result := pg_catalog.jsonb_build_object(
    'artifact_id', v_artifact.id,
    'print_job_id', v_artifact.print_job_id,
    'revision_number', v_artifact.revision_number,
    'revision_content_hash', v_artifact.revision_content_hash,
    'pdf_sha256', v_artifact.pdf_sha256,
    'page_count', v_artifact.page_count,
    'page_order', v_artifact.page_order,
    'color_space', v_artifact.color_space,
    'icc_profile_name', v_artifact.icc_profile_name,
    'icc_profile_sha256', v_artifact.icc_profile_sha256,
    'output_intent_present', v_artifact.output_intent_present,
    'fonts_embedded', v_artifact.fonts_embedded,
    'vector_artwork', v_artifact.vector_artwork,
    'dpi', v_artifact.dpi,
    'bleed_mm', v_artifact.bleed_mm,
    'trim_width_mm', v_artifact.trim_width_mm,
    'trim_height_mm', v_artifact.trim_height_mm,
    'converter_name', v_artifact.converter_name,
    'converter_version', v_artifact.converter_version,
    'registered_at', v_artifact.registered_at,
    'artifact_status', 'validated_private',
    'pdf_download_available', false,
    'print_dispatch_enabled', false
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.inspect_physical_card_production_artifact(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inspect_physical_card_production_artifact(uuid,uuid,text)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifact_access_events IS
'Append-only audit trail for staff metadata inspection of private physical-card production PDFs. No file bytes or storage paths are exposed.';

COMMIT;
