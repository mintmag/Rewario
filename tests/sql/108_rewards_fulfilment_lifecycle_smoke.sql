-- Migration 108: Rewards fulfilment queue and recovery security.
DO $$
DECLARE v_name TEXT;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class
    WHERE oid='public.reward_redemption_fulfilment_jobs'::regclass) THEN
    RAISE EXCEPTION 'Rewards fulfilment jobs must have RLS enabled';
  END IF;
  IF has_table_privilege('anon','public.reward_redemption_fulfilment_jobs','SELECT')
     OR has_table_privilege('authenticated','public.reward_redemption_fulfilment_jobs','SELECT')
     OR NOT has_table_privilege('service_role','public.reward_redemption_fulfilment_jobs','UPDATE') THEN
    RAISE EXCEPTION 'Rewards fulfilment job privileges are unsafe';
  END IF;
  FOREACH v_name IN ARRAY ARRAY[
    'approve_reward_redemption_for_fulfilment(uuid,uuid)',
    'claim_reward_redemption_fulfilment_jobs(integer)',
    'complete_reward_redemption_fulfilment_job(uuid,uuid,text,text,text)',
    'resolve_reward_redemption_fulfilment_review(uuid,uuid,text,text)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid=v_name::regprocedure AND p.prosecdef=TRUE
        AND pg_catalog.array_to_string(p.proconfig,',') LIKE '%search_path=""%'
    ) THEN RAISE EXCEPTION 'Rewards fulfilment RPC % is missing security hardening',v_name; END IF;
    IF pg_catalog.has_function_privilege('anon',v_name,'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated',v_name,'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role',v_name,'EXECUTE') THEN
      RAISE EXCEPTION 'Rewards fulfilment RPC % has unsafe execution grants',v_name;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.reward_redemption_fulfilment_jobs'::regclass
      AND conname='reward_fulfilment_lease_state_valid') THEN
    RAISE EXCEPTION 'Rewards fulfilment lease fencing constraint is missing';
  END IF;
  IF has_table_privilege('service_role','public.reward_redemption_events','UPDATE')
     OR has_table_privilege('service_role','public.reward_redemption_events','DELETE') THEN
    RAISE EXCEPTION 'Rewards audit event log must remain append-only';
  END IF;
END $$;
