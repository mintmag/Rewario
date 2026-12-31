-- REWARIO — MIGRATION 104
-- Transactional pre-print eligibility gate. This is NOT printer dispatch.
BEGIN;

INSERT INTO public.permissions(permission_key, description)
VALUES ('run_physical_card_preprint_gate',
  'Run the final audited eligibility gate for an integrity-verified physical-card production PDF.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key, permission_key)
VALUES ('super_admin','run_physical_card_preprint_gate'),
       ('fulfilment_manager','run_physical_card_preprint_gate')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_print_preprint_gate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL REFERENCES public.surprise_print_production_artifacts(id) ON DELETE RESTRICT,
  print_job_id uuid NOT NULL REFERENCES public.surprise_print_jobs(id) ON DELETE RESTRICT,
  revision_id uuid NOT NULL REFERENCES public.surprise_print_revisions(id) ON DELETE RESTRICT,
  staff_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  revision_content_hash text NOT NULL CHECK (revision_content_hash ~ '^[a-f0-9]{64}$'),
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  integrity_status text NOT NULL CHECK (integrity_status = 'verified'),
  gate_result text NOT NULL CHECK (gate_result = 'passed'),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 8 AND 128),
  checked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  dispatch_authorized boolean NOT NULL DEFAULT false CHECK (dispatch_authorized = false)
);
CREATE INDEX IF NOT EXISTS surprise_print_preprint_gate_artifact_idx
  ON public.surprise_print_preprint_gate_events(artifact_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS surprise_print_preprint_gate_staff_idx
  ON public.surprise_print_preprint_gate_events(staff_user_id, checked_at DESC);

ALTER TABLE public.surprise_print_preprint_gate_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_preprint_gate_events
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.run_physical_card_preprint_gate(
  p_staff_user_id uuid,
  p_artifact_id uuid,
  p_request_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_allowed boolean := false;
  v_artifact public.surprise_print_production_artifacts%ROWTYPE;
  v_job public.surprise_print_jobs%ROWTYPE;
  v_order public.surprise_orders%ROWTYPE;
  v_revision public.surprise_print_revisions%ROWTYPE;
  v_spec public.surprise_print_specifications%ROWTYPE;
  v_option public.surprise_print_options%ROWTYPE;
  v_integrity public.surprise_print_production_artifact_integrity_state%ROWTYPE;
  v_latest integer;
  v_event_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_staff_user_id IS NULL OR p_artifact_id IS NULL
    OR p_request_id IS NULL OR length(p_request_id) NOT BETWEEN 8 AND 128
  THEN RAISE EXCEPTION 'Invalid pre-print gate request.' USING ERRCODE = '22023'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_staff_user_id AND ur.role_key = 'super_admin'
      AND ur.scope_type = 'global' AND ur.scope_id = '*'
  ) OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    JOIN public.role_permissions rp ON rp.role_key = ur.role_key
    WHERE ur.user_id = p_staff_user_id AND ur.scope_type = 'global' AND ur.scope_id = '*'
      AND rp.permission_key = 'run_physical_card_preprint_gate'
  ) OR EXISTS (
    SELECT 1 FROM public.user_permissions up
    WHERE up.user_id = p_staff_user_id
      AND up.permission_key = 'run_physical_card_preprint_gate'
      AND up.scope_type = 'global' AND up.scope_id = '*'
      AND (up.expires_at IS NULL OR up.expires_at > v_now)
  ) INTO v_allowed;
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Not authorised to run the physical-card pre-print gate.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_artifact FROM public.surprise_print_production_artifacts
    WHERE id = p_artifact_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Production artifact not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_integrity FROM public.surprise_print_production_artifact_integrity_state
    WHERE artifact_id = v_artifact.id FOR UPDATE;
  IF NOT FOUND OR v_integrity.integrity_status <> 'verified'
    OR v_integrity.last_outcome <> 'match'
    OR v_integrity.last_expected_sha256 <> v_artifact.pdf_sha256
    OR v_integrity.last_observed_sha256 <> v_artifact.pdf_sha256
  THEN RAISE EXCEPTION 'Production PDF has not passed byte-integrity verification or is quarantined.' USING ERRCODE = '55000'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs
    WHERE id = v_artifact.print_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> v_artifact.revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'Print job approval or revision binding is no longer valid.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'The physical-card order is unpaid, cancelled or otherwise ineligible.' USING ERRCODE = '55000'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = v_job.id;
  IF v_latest IS DISTINCT FROM v_artifact.revision_number THEN
    RAISE EXCEPTION 'A newer proof revision exists; this artifact is stale.' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE id = v_artifact.revision_id AND print_job_id = v_job.id FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_number <> v_artifact.revision_number
    OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.sender_reviewed_by IS DISTINCT FROM v_order.sender_user_id
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.production_reviewed_by IS NULL
    OR v_revision.content_hash <> v_artifact.revision_content_hash
  THEN RAISE EXCEPTION 'Sender and independent internal approval of the exact revision are required.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  SELECT * INTO v_option FROM public.surprise_print_options
    WHERE id = v_job.print_option_id FOR UPDATE;
  IF v_spec.id IS NULL OR v_option.id IS NULL
    OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_option.specification_id <> v_spec.id
    OR NOT v_option.is_active OR v_option.is_temporarily_unavailable
    OR (v_option.available_from IS NOT NULL AND v_option.available_from > v_now)
    OR (v_option.available_until IS NOT NULL AND v_option.available_until <= v_now)
    OR v_artifact.trim_width_mm IS DISTINCT FROM v_spec.card_width_mm
    OR v_artifact.trim_height_mm IS DISTINCT FROM v_spec.card_height_mm
  THEN RAISE EXCEPTION 'Print specification or selected stock is paused, unavailable or mismatched.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_preprint_gate_events(
    artifact_id,print_job_id,revision_id,staff_user_id,revision_content_hash,
    pdf_sha256,integrity_status,gate_result,request_id,checked_at,dispatch_authorized
  ) VALUES (
    v_artifact.id,v_job.id,v_revision.id,p_staff_user_id,v_artifact.revision_content_hash,
    v_artifact.pdf_sha256,'verified','passed',p_request_id,v_now,false
  ) RETURNING id INTO v_event_id;

  RETURN pg_catalog.jsonb_build_object(
    'gate_event_id',v_event_id,
    'artifact_id',v_artifact.id,
    'print_job_id',v_job.id,
    'revision_number',v_artifact.revision_number,
    'gate_result','passed',
    'integrity_status','verified',
    'paid_order_verified',true,
    'sender_approval_verified',true,
    'internal_approval_verified',true,
    'production_specification_ready',true,
    'selected_stock_available',true,
    'dispatch_authorized',false,
    'printer_queue_created',false,
    'checked_at',v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.run_physical_card_preprint_gate(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.run_physical_card_preprint_gate(uuid,uuid,text)
  TO service_role;

COMMENT ON TABLE public.surprise_print_preprint_gate_events IS
'Append-only audit of passed final eligibility checks. A passed gate is not a printer release, queue entry, dispatch instruction or transfer authorisation.';

COMMIT;
