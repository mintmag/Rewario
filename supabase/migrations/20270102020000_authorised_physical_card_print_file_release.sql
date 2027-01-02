-- REWARIO — controlled physical-card print-file release.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES ('release_physical_card_print_file',
  'Release a short-lived private print PDF URL after the audited pre-print gate has passed.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('super_admin','release_physical_card_print_file'),
       ('fulfilment_manager','release_physical_card_print_file')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_print_file_release_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL REFERENCES public.surprise_print_production_artifacts(id) ON DELETE RESTRICT,
  print_job_id uuid NOT NULL REFERENCES public.surprise_print_jobs(id) ON DELETE RESTRICT,
  staff_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  gate_event_id uuid NOT NULL REFERENCES public.surprise_print_preprint_gate_events(id) ON DELETE RESTRICT,
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  release_status text NOT NULL CHECK (release_status IN ('authorised','url_issued','failed')),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS surprise_print_file_release_artifact_idx
  ON public.surprise_print_file_release_events(artifact_id,created_at DESC);
ALTER TABLE public.surprise_print_file_release_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_file_release_events FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.authorise_physical_card_print_file_release(
  p_staff_user_id uuid,p_artifact_id uuid,p_request_id text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE
  v_allowed boolean:=false;
  v_artifact public.surprise_print_production_artifacts%ROWTYPE;
  v_gate public.surprise_print_preprint_gate_events%ROWTYPE;
  v_integrity public.surprise_print_production_artifact_integrity_state%ROWTYPE;
  v_job public.surprise_print_jobs%ROWTYPE;
  v_order public.surprise_orders%ROWTYPE;
  v_revision public.surprise_print_revisions%ROWTYPE;
  v_event uuid;
  v_latest_revision integer;
  v_now timestamptz:=pg_catalog.clock_timestamp();
BEGIN
  IF p_staff_user_id IS NULL OR p_artifact_id IS NULL OR p_request_id IS NULL
    OR length(p_request_id) NOT BETWEEN 8 AND 128
  THEN RAISE EXCEPTION 'Invalid print release request.' USING ERRCODE='22023'; END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id=p_staff_user_id AND ur.role_key='super_admin'
      AND ur.scope_type='global' AND ur.scope_id='*'
  ) OR EXISTS(
    SELECT 1 FROM public.user_roles ur JOIN public.role_permissions rp ON rp.role_key=ur.role_key
    WHERE ur.user_id=p_staff_user_id AND ur.scope_type='global' AND ur.scope_id='*'
      AND rp.permission_key='release_physical_card_print_file'
  ) OR EXISTS(
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id=p_staff_user_id AND up.permission_key='release_physical_card_print_file'
      AND up.scope_type='global' AND up.scope_id='*'
      AND (up.expires_at IS NULL OR up.expires_at>v_now)
  ) INTO v_allowed;
  IF NOT v_allowed THEN RAISE EXCEPTION 'Not authorised to release print file.' USING ERRCODE='42501'; END IF;

  SELECT * INTO v_artifact FROM public.surprise_print_production_artifacts
    WHERE id=p_artifact_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production artifact not found.' USING ERRCODE='P0002'; END IF;

  SELECT * INTO v_gate FROM public.surprise_print_preprint_gate_events
    WHERE artifact_id=v_artifact.id AND gate_result='passed'
    ORDER BY checked_at DESC LIMIT 1;
  IF NOT FOUND OR v_gate.checked_at < v_now-interval '15 minutes'
    OR v_gate.pdf_sha256<>v_artifact.pdf_sha256
    OR v_gate.revision_content_hash<>v_artifact.revision_content_hash
  THEN RAISE EXCEPTION 'A recent successful pre-print gate is required.' USING ERRCODE='55000'; END IF;

  SELECT * INTO v_integrity FROM public.surprise_print_production_artifact_integrity_state
    WHERE artifact_id=v_artifact.id FOR UPDATE;
  IF NOT FOUND OR v_integrity.integrity_status<>'verified'
    OR v_integrity.last_outcome<>'match'
    OR v_integrity.last_expected_sha256<>v_artifact.pdf_sha256
    OR v_integrity.last_observed_sha256<>v_artifact.pdf_sha256
  THEN RAISE EXCEPTION 'Production PDF integrity is not verified.' USING ERRCODE='55000'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs WHERE id=v_artifact.print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE='P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders WHERE id=v_job.order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Surprise order not found.' USING ERRCODE='P0002'; END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions WHERE id=v_artifact.revision_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Approved print revision not found.' USING ERRCODE='P0002'; END IF;
  SELECT max(revision_number) INTO v_latest_revision FROM public.surprise_print_revisions WHERE print_job_id=v_job.id;
  IF v_latest_revision IS DISTINCT FROM v_artifact.revision_number THEN
    RAISE EXCEPTION 'A newer card revision exists; the old print file cannot be released.' USING ERRCODE='40001';
  END IF;
  IF v_job.job_status<>'approved' OR v_job.approval_status<>'approved'
    OR v_job.approved_content_hash<>v_artifact.revision_content_hash
    OR v_order.payment_status<>'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
    OR v_revision.revision_status<>'approved'
    OR v_revision.sender_review_status<>'approved'
    OR v_revision.production_review_status<>'approved'
    OR v_revision.content_hash<>v_artifact.revision_content_hash
  THEN RAISE EXCEPTION 'Current order or approval state blocks print release.' USING ERRCODE='40001'; END IF;

  INSERT INTO public.surprise_print_file_release_events(
    artifact_id,print_job_id,staff_user_id,gate_event_id,pdf_sha256,release_status,request_id
  ) VALUES(v_artifact.id,v_job.id,p_staff_user_id,v_gate.id,v_artifact.pdf_sha256,'authorised',p_request_id)
  RETURNING id INTO v_event;

  RETURN pg_catalog.jsonb_build_object(
    'release_event_id',v_event,'artifact_id',v_artifact.id,
    'storage_bucket',v_artifact.storage_bucket,'storage_object_path',v_artifact.storage_object_path,
    'pdf_sha256',v_artifact.pdf_sha256,'release_status','authorised'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.authorise_physical_card_print_file_release(uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.authorise_physical_card_print_file_release(uuid,uuid,text)
  TO service_role;
COMMENT ON TABLE public.surprise_print_file_release_events IS
'Append-only audit of staff-authorised short-lived print-file releases. This is a manual admin download, not automatic printer dispatch.';
COMMIT;
