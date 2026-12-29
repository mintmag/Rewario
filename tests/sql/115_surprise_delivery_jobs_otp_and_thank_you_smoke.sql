-- REWARIO STAGE 9.5.209 — verified Surprise delivery / Thank You smoke test
BEGIN;

DO $test$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'surprise_delivery_providers',
    'surprise_delivery_agents',
    'surprise_delivery_jobs',
    'surprise_delivery_job_events',
    'surprise_delivery_otp_challenges',
    'surprise_delivery_otp_notifications',
    'surprise_thank_you_access',
    'surprise_thank_you_responses',
    'surprise_thank_you_notification_outbox'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    IF pg_catalog.to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'Required delivery/Thank You table is missing: %', v_table;
    END IF;
    IF pg_catalog.has_table_privilege('anon', 'public.' || v_table, 'SELECT') THEN
      RAISE EXCEPTION 'Anonymous users must not directly read %', v_table;
    END IF;
    IF pg_catalog.has_table_privilege('authenticated', 'public.' || v_table, 'SELECT') THEN
      RAISE EXCEPTION 'Authenticated users must not directly read %', v_table;
    END IF;
    IF NOT pg_catalog.has_table_privilege('service_role', 'public.' || v_table, 'SELECT') THEN
      RAISE EXCEPTION 'Service role must be able to read %', v_table;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.surprise_delivery_jobs'::regclass
      AND conname = 'surprise_delivery_jobs_parcel_id_key'
  ) THEN
    RAISE EXCEPTION 'A parcel must not receive multiple active delivery jobs';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'surprise_delivery_otp_challenges'
      AND indexname = 'surprise_delivery_one_live_otp_per_job'
  ) THEN
    RAISE EXCEPTION 'One-live-OTP-per-job uniqueness guard is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'surprise_thank_you_responses'
      AND indexdef ILIKE '%UNIQUE%'
  ) THEN
    RAISE EXCEPTION 'Thank You response uniqueness guard is missing';
  END IF;

  IF pg_catalog.to_regprocedure('public.advance_surprise_delivery_job(uuid,uuid,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Atomic delivery transition function is missing';
  END IF;

  IF pg_catalog.to_regprocedure('public.confirm_surprise_delivery_with_otp(uuid,uuid,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Recipient OTP delivery confirmation function is missing';
  END IF;

  IF pg_catalog.to_regprocedure('public.open_surprise_thank_you(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Guest Thank You access activation function is missing';
  END IF;

  IF pg_catalog.to_regprocedure('public.submit_surprise_thank_you(uuid,text,text,numeric,text,numeric)') IS NULL THEN
    RAISE EXCEPTION 'Atomic one-response Thank You submission function is missing';
  END IF;

  IF pg_catalog.has_function_privilege('anon','public.open_surprise_thank_you(uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.open_surprise_thank_you(uuid)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.open_surprise_thank_you(uuid)','EXECUTE')
     OR pg_catalog.has_function_privilege('anon','public.submit_surprise_thank_you(uuid,text,text,numeric,text,numeric)','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.submit_surprise_thank_you(uuid,text,text,numeric,text,numeric)','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role','public.submit_surprise_thank_you(uuid,text,text,numeric,text,numeric)','EXECUTE') THEN
    RAISE EXCEPTION 'Guest Thank You RPCs must be service-role-only; browser access must go through the token-checking Edge Function';
  END IF;

  IF (
    SELECT pg_catalog.count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='surprise_thank_you_responses'
      AND column_name IN ('voice_object_reference','voice_duration_seconds','video_object_reference','video_duration_seconds')
  ) <> 4 THEN
    RAISE EXCEPTION 'Thank You voice/video response columns are incomplete';
  END IF;

  IF pg_catalog.position('notification_inbox' IN pg_catalog.pg_get_functiondef(
    'public.submit_surprise_thank_you(uuid,text,text,numeric,text,numeric)'::regprocedure
  )) = 0 THEN
    RAISE EXCEPTION 'Sender in-app notification is not part of the atomic Thank You submission';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.permissions
    WHERE permission_key = 'perform_delivery_job'
  ) THEN
    RAISE EXCEPTION 'Delivery-agent permission was not registered';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.role_permissions
    WHERE role_key = 'delivery_agent'
      AND permission_key = 'perform_delivery_job'
  ) THEN
    RAISE EXCEPTION 'Delivery-agent role does not have its scoped job permission';
  END IF;
END;
$test$;

ROLLBACK;
