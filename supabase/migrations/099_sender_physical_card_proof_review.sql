-- REWARIO — MIGRATION 099
-- Sender review of immutable physical-card proof revisions.
-- Sender approval is distinct from internal production approval.
BEGIN;

ALTER TABLE public.surprise_print_revisions
  ADD COLUMN IF NOT EXISTS sender_review_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS sender_reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sender_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS sender_review_note text;

ALTER TABLE public.surprise_print_revisions
  DROP CONSTRAINT IF EXISTS surprise_print_revisions_sender_review_status_check;
ALTER TABLE public.surprise_print_revisions
  ADD CONSTRAINT surprise_print_revisions_sender_review_status_check
  CHECK (sender_review_status IN ('pending','approved','revision_requested'));

ALTER TABLE public.surprise_print_revisions
  DROP CONSTRAINT IF EXISTS surprise_print_revisions_sender_review_consistency_check;
ALTER TABLE public.surprise_print_revisions
  ADD CONSTRAINT surprise_print_revisions_sender_review_consistency_check
  CHECK (
    (sender_review_status = 'pending' AND sender_reviewed_by IS NULL AND sender_reviewed_at IS NULL)
    OR
    (sender_review_status IN ('approved','revision_requested')
      AND sender_reviewed_by IS NOT NULL AND sender_reviewed_at IS NOT NULL)
  );

CREATE TABLE IF NOT EXISTS public.surprise_print_sender_review_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  print_job_id uuid NOT NULL REFERENCES public.surprise_print_jobs(id) ON DELETE RESTRICT,
  revision_id uuid NOT NULL REFERENCES public.surprise_print_revisions(id) ON DELETE RESTRICT,
  sender_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approved','revision_requested')),
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  note text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS surprise_print_sender_review_events_job_idx
  ON public.surprise_print_sender_review_events(print_job_id, created_at DESC);

ALTER TABLE public.surprise_print_sender_review_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_sender_review_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON TABLE public.surprise_print_sender_review_events TO service_role;

CREATE OR REPLACE FUNCTION private.record_surprise_print_sender_review(
  p_sender_user_id uuid,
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
  v_latest integer;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF p_sender_user_id IS NULL OR p_print_job_id IS NULL OR p_revision_number < 1
    OR p_content_hash IS NULL OR p_content_hash !~ '^[a-f0-9]{64}$'
    OR p_decision NOT IN ('approved','revision_requested')
    OR (p_note IS NOT NULL AND pg_catalog.length(p_note) > 1000)
    OR (p_decision = 'revision_requested' AND pg_catalog.length(pg_catalog.btrim(coalesce(p_note,''))) < 10)
  THEN RAISE EXCEPTION 'Invalid sender proof review.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.sender_user_id <> p_sender_user_id
    OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Sender is not authorised to review this proof.' USING ERRCODE = '42501'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest proof revision can be reviewed.' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number
    FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'submitted'
    OR v_revision.sender_review_status <> 'pending'
    OR v_revision.content_hash <> p_content_hash
  THEN RAISE EXCEPTION 'This proof changed or is no longer awaiting sender review.' USING ERRCODE = '40001'; END IF;

  UPDATE public.surprise_print_revisions
    SET sender_review_status = p_decision,
        sender_reviewed_by = p_sender_user_id,
        sender_reviewed_at = v_now,
        sender_review_note = NULLIF(pg_catalog.btrim(coalesce(p_note,'')), '')
    WHERE id = v_revision.id;

  INSERT INTO public.surprise_print_sender_review_events(
    print_job_id, revision_id, sender_user_id, decision, content_hash, note, created_at
  ) VALUES (
    p_print_job_id, v_revision.id, p_sender_user_id, p_decision, p_content_hash,
    NULLIF(pg_catalog.btrim(coalesce(p_note,'')), ''), v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'print_job_id', p_print_job_id, 'revision_number', p_revision_number,
    'decision', p_decision, 'content_hash', p_content_hash, 'reviewed_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.record_surprise_print_sender_review(uuid,uuid,integer,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_surprise_print_sender_review(uuid,uuid,integer,text,text,text)
  TO service_role;

COMMENT ON COLUMN public.surprise_print_revisions.sender_review_status IS
'Sender-facing approval of the exact immutable proof. This is not internal production approval and never authorises print dispatch.';

COMMIT;
