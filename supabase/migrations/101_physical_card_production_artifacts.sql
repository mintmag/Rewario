-- REWARIO — MIGRATION 101
-- Immutable, private production-PDF registration after sender and internal approval.
BEGIN;

CREATE TABLE IF NOT EXISTS public.surprise_print_production_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  print_job_id uuid NOT NULL REFERENCES public.surprise_print_jobs(id) ON DELETE RESTRICT,
  revision_id uuid NOT NULL REFERENCES public.surprise_print_revisions(id) ON DELETE RESTRICT,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  revision_content_hash text NOT NULL CHECK (revision_content_hash ~ '^[a-f0-9]{64}$'),
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  storage_bucket text NOT NULL DEFAULT 'rewario-physical-card-production-private'
    CHECK (storage_bucket = 'rewario-physical-card-production-private'),
  storage_object_path text NOT NULL UNIQUE,
  page_count integer NOT NULL CHECK (page_count = 3),
  page_order text[] NOT NULL CHECK (page_order = ARRAY['front','inside','back']::text[]),
  color_space text NOT NULL CHECK (color_space = 'CMYK'),
  icc_profile_name text NOT NULL CHECK (length(btrim(icc_profile_name)) BETWEEN 3 AND 160),
  icc_profile_sha256 text NOT NULL CHECK (icc_profile_sha256 ~ '^[a-f0-9]{64}$'),
  output_intent_present boolean NOT NULL CHECK (output_intent_present),
  fonts_embedded boolean NOT NULL CHECK (fonts_embedded),
  vector_artwork boolean NOT NULL CHECK (vector_artwork),
  dpi integer NOT NULL CHECK (dpi = 300),
  bleed_mm numeric(6,2) NOT NULL CHECK (bleed_mm = 3),
  trim_width_mm numeric(8,2) NOT NULL CHECK (trim_width_mm > 0),
  trim_height_mm numeric(8,2) NOT NULL CHECK (trim_height_mm > 0),
  source_artwork_sha256 jsonb NOT NULL
    CHECK (jsonb_typeof(source_artwork_sha256) = 'array' AND jsonb_array_length(source_artwork_sha256) = 3),
  converter_name text NOT NULL CHECK (length(btrim(converter_name)) BETWEEN 2 AND 100),
  converter_version text NOT NULL CHECK (length(btrim(converter_version)) BETWEEN 2 AND 60),
  converter_attestation jsonb NOT NULL CHECK (jsonb_typeof(converter_attestation) = 'object'),
  registered_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT surprise_print_production_artifact_revision_once UNIQUE (revision_id),
  CONSTRAINT surprise_print_production_artifact_path_check
    CHECK (storage_object_path !~ '(^/|\.\.|https?://|\\\\)')
);

CREATE INDEX IF NOT EXISTS surprise_print_production_artifacts_job_idx
  ON public.surprise_print_production_artifacts(print_job_id, registered_at DESC);

ALTER TABLE public.surprise_print_production_artifacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_print_production_artifacts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.register_physical_card_production_artifact(
  p_print_job_id uuid,
  p_revision_number integer,
  p_revision_content_hash text,
  p_pdf_sha256 text,
  p_storage_object_path text,
  p_attestation jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_job public.surprise_print_jobs%ROWTYPE;
  v_order public.surprise_orders%ROWTYPE;
  v_revision public.surprise_print_revisions%ROWTYPE;
  v_spec public.surprise_print_specifications%ROWTYPE;
  v_latest integer;
  v_artifact_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_print_job_id IS NULL OR p_revision_number IS NULL OR p_revision_number < 1
    OR p_revision_content_hash IS NULL OR p_revision_content_hash !~ '^[a-f0-9]{64}$'
    OR p_pdf_sha256 IS NULL OR p_pdf_sha256 !~ '^[a-f0-9]{64}$'
    OR p_storage_object_path IS NULL
    OR p_storage_object_path !~ '^[0-9a-f-]{36}/rev-[1-9][0-9]*/[a-f0-9]{64}\.pdf$'
    OR p_attestation IS NULL OR pg_catalog.jsonb_typeof(p_attestation) <> 'object'
  THEN RAISE EXCEPTION 'Invalid production artifact registration.' USING ERRCODE = '22023'; END IF;

  IF p_attestation->>'pdf_sha256' IS DISTINCT FROM p_pdf_sha256
    OR p_attestation->>'approved_revision_sha256' IS DISTINCT FROM p_revision_content_hash
    OR p_attestation->>'page_count' IS DISTINCT FROM '3'
    OR p_attestation->'page_order' IS DISTINCT FROM '["front","inside","back"]'::jsonb
    OR p_attestation->>'color_space' IS DISTINCT FROM 'CMYK'
    OR p_attestation->>'output_intent_present' IS DISTINCT FROM 'true'
    OR p_attestation->>'fonts_embedded' IS DISTINCT FROM 'true'
    OR p_attestation->>'vector_artwork' IS DISTINCT FROM 'true'
    OR p_attestation->>'dpi' IS DISTINCT FROM '300'
    OR p_attestation->>'bleed_mm' IS DISTINCT FROM '3'
    OR coalesce(p_attestation->>'icc_profile_sha256','') !~ '^[a-f0-9]{64}
    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'icc_profile_name',''))) NOT BETWEEN 3 AND 160
    OR coalesce(p_attestation->>'icc_profile_sha256','') !~ '^[a-f0-9]{64} FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm IS DISTINCT FROM (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm IS DISTINCT FROM (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;

    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'converter_name',''))) NOT BETWEEN 2 AND 100
    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'converter_version',''))) NOT BETWEEN 2 AND 60
  THEN RAISE EXCEPTION 'Production converter attestation is incomplete or inconsistent.' USING ERRCODE = '22023'; END IF;

  IF pg_catalog.jsonb_typeof(p_attestation->'source_artwork_sha256') <> 'array'
    OR p_attestation->'source_artwork_sha256' IS NULL
  THEN RAISE EXCEPTION 'Three source-artwork hashes are required.' USING ERRCODE = '22023'; END IF;
  IF pg_catalog.jsonb_array_length(p_attestation->'source_artwork_sha256') <> 3
    OR EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements_text(p_attestation->'source_artwork_sha256') AS item(value)
      WHERE item.value !~ '^[a-f0-9]{64} FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm <> (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm <> (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;

    )
  THEN RAISE EXCEPTION 'Three valid source-artwork hashes are required.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm <> (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm <> (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;

    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'icc_profile_name',''))) NOT BETWEEN 3 AND 160
    OR coalesce(p_attestation->>'icc_profile_sha256','') !~ '^[a-f0-9]{64} FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm <> (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm <> (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;

    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'converter_name',''))) NOT BETWEEN 2 AND 100
    OR pg_catalog.length(pg_catalog.btrim(coalesce(p_attestation->>'converter_version',''))) NOT BETWEEN 2 AND 60
  THEN RAISE EXCEPTION 'Production converter attestation is incomplete or inconsistent.' USING ERRCODE = '22023'; END IF;

  IF pg_catalog.jsonb_typeof(p_attestation->'source_artwork_sha256') <> 'array'
    OR p_attestation->'source_artwork_sha256' IS NULL
  THEN RAISE EXCEPTION 'Three source-artwork hashes are required.' USING ERRCODE = '22023'; END IF;
  IF pg_catalog.jsonb_array_length(p_attestation->'source_artwork_sha256') <> 3
    OR EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements_text(p_attestation->'source_artwork_sha256') AS item(value)
      WHERE item.value !~ '^[a-f0-9]{64} FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm <> (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm <> (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;

    )
  THEN RAISE EXCEPTION 'Three valid source-artwork hashes are required.' USING ERRCODE = '22023'; END IF;

  SELECT * INTO v_job FROM public.surprise_print_jobs
    WHERE id = p_print_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Print job not found.' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_order FROM public.surprise_orders
    WHERE id = v_job.order_id FOR UPDATE;
  IF NOT FOUND OR v_order.payment_status <> 'paid' OR NOT v_order.includes_physical_card
    OR v_order.order_status IN ('cancelled','payment_failed','refund_pending','refunded')
  THEN RAISE EXCEPTION 'Order is not eligible for production export.' USING ERRCODE = '55000'; END IF;

  IF v_job.job_status <> 'approved' OR v_job.approval_status <> 'approved'
    OR v_job.approved_content_hash <> p_revision_content_hash
    OR v_job.specification_id IS NULL OR v_job.print_option_id IS NULL
  THEN RAISE EXCEPTION 'The print job has not passed both approval gates.' USING ERRCODE = '40001'; END IF;

  SELECT max(revision_number) INTO v_latest FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id;
  IF v_latest IS DISTINCT FROM p_revision_number THEN
    RAISE EXCEPTION 'Only the latest approved revision can receive a production file.' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO v_revision FROM public.surprise_print_revisions
    WHERE print_job_id = p_print_job_id AND revision_number = p_revision_number FOR UPDATE;
  IF NOT FOUND OR v_revision.revision_status <> 'approved'
    OR v_revision.sender_review_status <> 'approved'
    OR v_revision.production_review_status <> 'approved'
    OR v_revision.content_hash <> p_revision_content_hash
  THEN RAISE EXCEPTION 'Sender approval, internal approval or exact revision hash is missing.' USING ERRCODE = '40001'; END IF;

  SELECT * INTO v_spec FROM public.surprise_print_specifications
    WHERE id = v_job.specification_id FOR SHARE;
  IF NOT FOUND OR NOT v_spec.is_active OR NOT v_spec.production_ready
    OR v_spec.card_width_mm <> (p_attestation->>'trim_width_mm')::numeric
    OR v_spec.card_height_mm <> (p_attestation->>'trim_height_mm')::numeric
  THEN RAISE EXCEPTION 'Production export dimensions do not match the active approved specification.' USING ERRCODE = '55000'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.surprise_print_options o
    WHERE o.id = v_job.print_option_id
      AND (NOT o.is_active OR o.is_temporarily_unavailable
        OR o.specification_id <> v_spec.id
        OR (o.available_from IS NOT NULL AND o.available_from > v_now)
        OR (o.available_until IS NOT NULL AND o.available_until <= v_now))
  ) OR NOT EXISTS (SELECT 1 FROM public.surprise_print_options o WHERE o.id = v_job.print_option_id)
  THEN RAISE EXCEPTION 'The selected print stock is no longer available.' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.surprise_print_production_artifacts (
    print_job_id,revision_id,revision_number,revision_content_hash,pdf_sha256,
    storage_object_path,page_count,page_order,color_space,icc_profile_name,icc_profile_sha256,
    output_intent_present,fonts_embedded,vector_artwork,dpi,bleed_mm,trim_width_mm,trim_height_mm,
    source_artwork_sha256,converter_name,converter_version,converter_attestation,registered_at
  ) VALUES (
    v_job.id,v_revision.id,p_revision_number,p_revision_content_hash,p_pdf_sha256,
    p_storage_object_path,3,ARRAY['front','inside','back']::text[],'CMYK',
    pg_catalog.btrim(p_attestation->>'icc_profile_name'),pg_catalog.lower(p_attestation->>'icc_profile_sha256'),
    true,true,true,300,3,
    (p_attestation->>'trim_width_mm')::numeric,(p_attestation->>'trim_height_mm')::numeric,
    p_attestation->'source_artwork_sha256',
    pg_catalog.btrim(p_attestation->>'converter_name'),pg_catalog.btrim(p_attestation->>'converter_version'),
    p_attestation,v_now
  ) RETURNING id INTO v_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'artifact_id',v_artifact_id,'print_job_id',v_job.id,'revision_number',p_revision_number,
    'pdf_sha256',p_pdf_sha256,'registered_at',v_now,
    'artifact_status','validated_private','print_dispatch_enabled',false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)
  TO service_role;

COMMENT ON TABLE public.surprise_print_production_artifacts IS
'Private immutable CMYK production PDF registrations, bound to exact sender-approved and internally approved proof revisions. Registration never queues or dispatches printing.';

COMMIT;
