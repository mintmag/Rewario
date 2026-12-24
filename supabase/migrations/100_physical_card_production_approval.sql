-- REWARIO — MIGRATION 100
-- Independent internal production approval after sender proof approval.
BEGIN;

ALTER TABLE public.surprise_print_revisions
  ADD COLUMN IF NOT EXISTS production_review_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS production_reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS production_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS production_review_note text;

ALTER TABLE public.surprise_print_revisions
  DROP CONSTRAINT IF EXISTS surprise_print_revisions_production_review_status_check;
ALTER TABLE public.surprise_print_revisions
  ADD CONSTRAINT surprise_print_revisions_production_review_status_check
  CHECK (production_review_status IN ('pending','approved','rejected'));

ALTER TABLE public.surprise_print_revisions
  DROP CONSTRAINT IF EXISTS surprise_print_revisions_production_review_consistency_check;
ALTER TABLE public.surprise_print_revisions
  ADD CONSTRAINT surprise_print_revisions_production_review_consistency_check
  CHECK (
    (production_review_status = 'pending' AND production_reviewed_by IS NULL AND production_reviewed_at IS NULL)
    OR
    (production_review_status IN ('approved','rejected')
      AND production_reviewed_by IS NOT NULL AND production_reviewed_at IS NOT NULL)
  );

CREATE TABLE IF NOT EXISTS public.surprise_print_production_approval_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  print_job_id uuid NOT NULL REFERENCES public.surprise_print_jobs(id) ON DELETE RESTRICT,
  revision_id uuid NOT NULL REFERENCES public.surprise_print_revisions(id) ON DELETE RESTRICT,
  reviewer_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  note text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE UNIQUE INDEX IF NOT EXISTS surprise_print_production_approval_once_idx
  ON public.surprise_print_production_approval_events(revision_id);
CREATE INDEX IF NOT EXISTS surprise_print_production_approval_job_idx
  ON public.surprise_print_production_approval_events(print_job_id,created_at DESC);

ALTER TABLE public.surprise_print_production_approval_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_production_approval_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON TABLE public.surprise_print_production_approval_events TO service_role;

INSERT INTO public.permissions(permission_key,description)
VALUES ('approve_physical_card_production',
  'Independently review sender-approved physical-card proofs for production eligibility.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions(role_key,permission_key)
VALUES ('super_admin','approve_physical_card_production'),
       ('fulfilment_manager','approve_physical_card_production')
ON CONFLICT (role_key,permission_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.record_physical_card_production_approval(
  p_reviewer_user_id uuid,
  p_print_job_id uuid,
  p_revision_number integer,
  p_content_hash text,
  p_decision text,
  p_note text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_job public.surprise_print_jobs%ROWTYPE;
  v_order public.surprise_orders%ROWTYPE;
  v_revision public.surprise_print_revisions%ROWTYPE;
  v_option public.surprise_print_options%ROWTYPE;
  v_spec public.surprise_print_specifications%ROWTYPE;
  v_latest integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_reviewer_user_id IS NULL OR p_print_job_id IS NULL OR p_revision_number < 1
    OR p_content_hash IS NULL OR p_content_hash !~ '^[a-f0-9]{64}$'
    OR p_decision NOT IN ('approved','rejected')
    OR (p_note IS NOT NULL AND pg_catalog.length(p_note) > 1000)
    OR (p_decision = 'rejected' AND pg_catalog.length(pg_catalog.btrim(coalesce(p_note,''))) < 10)
  THEN RAISE EXCEPTION 'Invalid production approval request.' USING ERRCODE = '22023'; END IF;

  IF NOT (
    EXISTS (
      SELECT 1 FROM public.user_roles ur
      JOIN public.role_permissions rp ON rp.role_key = ur.role_key
      WHERE ur.user_id = p_reviewer_user_id
        AND ur.scope_type = 'global' AND ur.scope_id = '*'
        AND rp.permission_key = 'approve_physical_card_production'
    )
    OR EXISTS (
      SELECT 1 FROM public.user_permissions up
      WHERE up.user_id = p_reviewer_user_id
        AND up.permission_key = 'approve_physical_card_production'
        AND up.scope_type = 'global' AND up.scope_id = '*'
        AND (up.expires_at IS NULL OR up.expires_at > v_now)
    )
  ) THEN RAISE EXCEPTION 'Not authorised for physical-card production approval.' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
    OR v_order.sender_user_id = p_reviewer_user_id
  THEN RAISE EXCEPTION 'Order is not eligible for independent production review.' USING ERRCODE = '42501'; END IF;

  IF v_job.job_status <> 'awaiting_approval' OR v_job.approval_status <> 'pending'
  THEN RAISE EXCEPTION 'Print job is not awaiting production approval.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number
  THEN RAISE EXCEPTION 'Only the latest proof revision may be approved.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'submitted'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.sender_reviewed_by <> v_order.sender_user_id
    OR v_revision.production_review_status <> 'pending'
    OR v_revision.content_hash <> p_content_hash
  THEN RAISE EXCEPTION 'The exact proof has not received valid sender approval or has changed.' USING ERRCODE = '40001'; END IF;

  IF v_job.print_option_id IS NULL OR v_job.specification_id IS NULL
  THEN RAISE EXCEPTION 'A configured print option and specification are required.' USING ERRCODE = '55000'; END IF;

  SELECT * INTO v_option FROM public.surprise_print_options
    WHERE id = v_job.print_option_id FOR SHARE;
  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;

  IF v_option.id IS NULL OR v_spec.id IS NULL OR v_option.specification_id <> v_spec.id
    OR NOT v_option.is_active OR v_option.is_temporarily_unavailable
    OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR (v_option.available_from IS NOT NULL AND v_option.available_from > v_now)
    OR (v_option.available_until IS NOT NULL AND v_option.available_until <= v_now)
  THEN RAISE EXCEPTION 'Print stock or production specification is not currently ready.' USING ERRCODE = '55000'; END IF;

  IF p_decision = 'approved' THEN
    UPDATE public.surprise_print_revisions
      SET production_review_status = 'approved',
          production_reviewed_by = p_reviewer_user_id,
          production_reviewed_at = v_now,
          production_review_note = NULLIF(pg_catalog.btrim(coalesce(p_note,'')), ''),
          revision_status = 'approved',
          reviewed_by = p_reviewer_user_id,
          reviewed_at = v_now,
          review_notes = NULLIF(pg_catalog.btrim(coalesce(p_note,'')), '')
      WHERE id = v_revision.id;

    UPDATE public.surprise_print_jobs
      SET approval_status = 'approved',
          approved_by = p_reviewer_user_id,
          approved_at = v_now,
          approved_content_hash = p_content_hash,
          job_status = 'approved',
          updated_at = v_now
      WHERE id = v_job.id AND job_status = 'awaiting_approval' AND approval_status = 'pending';
    IF NOT FOUND THEN RAISE EXCEPTION 'Print job changed during approval.' USING ERRCODE = '40001'; END IF;
  ELSE
    UPDATE public.surprise_print_revisions
      SET production_review_status = 'rejected',
          production_reviewed_by = p_reviewer_user_id,
          production_reviewed_at = v_now,
          production_review_note = pg_catalog.btrim(p_note),
          revision_status = 'rejected',
          reviewed_by = p_reviewer_user_id,
          reviewed_at = v_now,
          review_notes = pg_catalog.btrim(p_note)
      WHERE id = v_revision.id;
    UPDATE public.surprise_print_jobs
      SET approval_status = 'rejected',
          approved_by = NULL, approved_at = NULL, approved_content_hash = NULL,
          job_status = 'awaiting_approval', updated_at = v_now
      WHERE id = v_job.id;
  END IF;

  INSERT INTO public.surprise_print_production_approval_events(
    print_job_id,revision_id,reviewer_user_id,decision,content_hash,note,created_at
  ) VALUES (
    v_job.id,v_revision.id,p_reviewer_user_id,p_decision,p_content_hash,
    NULLIF(pg_catalog.btrim(coalesce(p_note,'')),''),v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'print_job_id',v_job.id,'revision_number',p_revision_number,
    'decision',p_decision,'content_hash',p_content_hash,'reviewed_at',v_now,
    'print_job_status',CASE WHEN p_decision='approved' THEN 'approved' ELSE 'awaiting_approval' END,
    'print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_physical_card_production_approval(uuid,uuid,integer,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_physical_card_production_approval(uuid,uuid,integer,text,text,text)
  TO service_role;

COMMENT ON COLUMN public.surprise_print_revisions.production_review_status IS
'Independent internal production review, separate from sender proof approval. Approval does not queue or dispatch printing.';

COMMIT;
