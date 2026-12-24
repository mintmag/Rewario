-- Stage 9.5.239: permanent rewards points policy smoke test.
-- Run after the clean ordered application of all 105 repository migrations.
DO $test$
DECLARE
  v_definition text;
  v_count bigint;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(oid) INTO v_definition
  FROM pg_catalog.pg_constraint
  WHERE conrelid='public.reward_points_ledger'::regclass
    AND conname='reward_points_never_expire';
  IF v_definition IS NULL OR v_definition NOT LIKE '%expires_at IS NULL%'
    OR v_definition NOT LIKE '%expiration%'
  THEN RAISE EXCEPTION 'Reward ledger must prohibit expiry timestamps and expiration entries.'; END IF;

  SELECT count(*) INTO v_count FROM public.reward_earning_rules
  WHERE points_expiry_days IS NOT NULL;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Reward earning rules must not expire points.'; END IF;

  SELECT count(*) INTO v_count FROM public.reward_campaigns
  WHERE points_expiry_days IS NOT NULL;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Reward campaigns must not expire points.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.reward_earning_rules'::regclass
      AND conname='reward_earning_rules_points_never_expire'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.reward_campaigns'::regclass
      AND conname='reward_campaigns_points_never_expire'
  ) THEN RAISE EXCEPTION 'Permanent points constraints are incomplete.'; END IF;

  IF NOT has_table_privilege('authenticated','public.reward_accounts','SELECT')
     OR NOT has_table_privilege('authenticated','public.reward_points_ledger','SELECT')
     OR has_table_privilege('anon','public.reward_accounts','SELECT')
     OR has_table_privilege('anon','public.reward_points_ledger','SELECT')
     OR NOT has_table_privilege('service_role','public.reward_accounts','SELECT')
     OR NOT has_table_privilege('service_role','public.reward_points_ledger','SELECT')
  THEN RAISE EXCEPTION 'Reward account and ledger SELECT privileges must remain authenticated/RLS-scoped and service-role available.'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid='public.reward_accounts'::regclass AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid='public.reward_points_ledger'::regclass AND relrowsecurity
  ) THEN RAISE EXCEPTION 'Reward account and ledger RLS must remain enabled.'; END IF;

  IF NOT has_function_privilege('service_role','public.post_reward_points_entry(uuid,text,text,bigint,text,text,uuid,text,timestamp with time zone,jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.post_reward_points_entry(uuid,text,text,bigint,text,text,uuid,text,timestamp with time zone,jsonb)','EXECUTE')
  THEN RAISE EXCEPTION 'Reward ledger posting must remain service-role-only.'; END IF;
END;
$test$;
