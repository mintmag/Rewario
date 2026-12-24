-- Stage 9.5.232: private, approval-bound production PDF registration.
DO $test$
DECLARE
  v_definition text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='surprise_print_production_artifacts'
      AND c.relrowsecurity
  ) THEN RAISE EXCEPTION 'Production artifact registry must have RLS enabled.'; END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.role_table_grants
    WHERE table_schema='public' AND table_name='surprise_print_production_artifacts'
      AND grantee IN ('anon','authenticated','service_role')
      AND privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
  ) THEN RAISE EXCEPTION 'Direct table access must remain revoked.'; END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.register_physical_card_production_artifact(uuid,integer,text,text,text,jsonb)'::regprocedure
  ) INTO v_definition;
  FOREACH v_definition IN ARRAY ARRAY[v_definition] LOOP
    IF v_definition NOT LIKE '%sender_review_status%'
      OR v_definition NOT LIKE '%production_review_status%'
      OR v_definition NOT LIKE '%approved_content_hash%'
      OR v_definition NOT LIKE '%is_temporarily_unavailable%'
      OR v_definition NOT LIKE '%source_artwork_sha256%'
      OR v_definition NOT LIKE '%CMYK%'
    THEN RAISE EXCEPTION 'Production artifact RPC is missing a required approval or colour-management gate.'; END IF;
  END LOOP;
END;
$test$;
