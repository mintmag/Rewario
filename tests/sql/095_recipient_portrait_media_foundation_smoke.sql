-- Stage 9.5.215 — recipient portrait media foundation.
DO $test$
DECLARE
  v_media_type TEXT;
  v_purpose TEXT;
  v_attachment_role TEXT;
  v_job_type TEXT;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO v_media_type
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.media_assets'::regclass AND conname = 'media_assets_media_type_check';
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO v_purpose
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.media_assets'::regclass AND conname = 'media_assets_purpose_check';
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO v_attachment_role
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.media_attachments'::regclass AND conname = 'media_attachments_attachment_role_check';
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO v_job_type
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'public.media_processing_jobs'::regclass AND conname = 'media_processing_jobs_job_type_check';

  IF v_media_type NOT LIKE '%image%' OR v_purpose NOT LIKE '%recipient_portrait%'
    OR v_attachment_role NOT LIKE '%recipient_portrait%'
    OR v_job_type NOT LIKE '%sanitize_image%' OR v_job_type NOT LIKE '%generate_portrait_derivative%' THEN
    RAISE EXCEPTION 'Recipient portrait media constraints are incomplete.';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.media_assets'::regclass)
    OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.media_attachments'::regclass)
    OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.media_processing_jobs'::regclass) THEN
    RAISE EXCEPTION 'Media tables must retain row-level security.';
  END IF;

  IF pg_catalog.to_regprocedure('public.claim_recipient_portrait_processing_job(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Atomic portrait job claim function is missing.';
  END IF;

  IF has_function_privilege('anon','public.claim_recipient_portrait_processing_job(uuid)','EXECUTE')
    OR has_function_privilege('authenticated','public.claim_recipient_portrait_processing_job(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Portrait job claim must not be executable by client roles.';
  END IF;

  IF has_table_privilege('anon','public.media_assets','SELECT')
    OR has_table_privilege('authenticated','public.media_assets','SELECT')
    OR has_table_privilege('anon','public.media_attachments','SELECT')
    OR has_table_privilege('authenticated','public.media_attachments','SELECT') THEN
    RAISE EXCEPTION 'Direct client access to private media metadata must remain revoked.';
  END IF;
END;
$test$;
