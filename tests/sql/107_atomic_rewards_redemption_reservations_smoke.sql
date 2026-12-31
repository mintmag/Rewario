-- Migration 107: atomic Rewards reservation and cancellation controls.
DO $$
DECLARE
  v_function RECORD;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class
          WHERE oid = 'public.reward_redemption_reservations'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_catalog.pg_class
          WHERE oid = 'public.reward_redemption_events'::regclass) THEN
    RAISE EXCEPTION 'Rewards reservation and event tables must have RLS enabled.';
  END IF;

  IF has_table_privilege('anon','public.reward_redemption_reservations','SELECT')
     OR has_table_privilege('authenticated','public.reward_redemption_reservations','SELECT')
     OR has_table_privilege('anon','public.reward_redemption_events','SELECT')
     OR has_table_privilege('authenticated','public.reward_redemption_events','SELECT')
     OR has_table_privilege('anon','public.reward_redemption_events','INSERT')
     OR has_table_privilege('authenticated','public.reward_redemption_events','INSERT')
     OR NOT has_table_privilege('service_role','public.reward_redemption_reservations','SELECT')
     OR NOT has_table_privilege('service_role','public.reward_redemption_events','INSERT')
     OR has_table_privilege('service_role','public.reward_redemption_events','UPDATE')
     OR has_table_privilege('service_role','public.reward_redemption_events','DELETE') THEN
    RAISE EXCEPTION 'Rewards reservation tables have unsafe client or service privileges.';
  END IF;

  FOR v_function IN
    SELECT p.oid::regprocedure AS signature, p.prosecdef, p.proconfig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND p.proname IN ('reserve_reward_redemption_atomic','cancel_reward_redemption_atomic')
  LOOP
    IF v_function.prosecdef IS DISTINCT FROM TRUE
       OR pg_catalog.array_to_string(v_function.proconfig, ',') NOT LIKE '%search_path=""%' THEN
      RAISE EXCEPTION 'Rewards transaction RPC must be SECURITY DEFINER with empty search_path: %', v_function.signature;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public'
        AND p.proname IN ('reserve_reward_redemption_atomic','cancel_reward_redemption_atomic')) <> 2 THEN
    RAISE EXCEPTION 'Both Rewards transaction RPCs must exist.';
  END IF;

  IF has_function_privilege('anon','public.reserve_reward_redemption_atomic(uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.reserve_reward_redemption_atomic(uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('anon','public.cancel_reward_redemption_atomic(uuid,uuid)','EXECUTE')
     OR has_function_privilege('authenticated','public.cancel_reward_redemption_atomic(uuid,uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.reserve_reward_redemption_atomic(uuid,uuid,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.cancel_reward_redemption_atomic(uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Rewards transaction RPC execution privileges are unsafe.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid='public.reward_redemption_events'::regclass
      AND tgname='reward_redemption_events_append_only'
      AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Rewards redemption audit events must be append-only.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid='public.reward_redemption_reservations'::regclass
      AND conname='reward_redemption_reservations_redemption_id_key') THEN
    RAISE EXCEPTION 'Only one inventory reservation may exist per redemption.';
  END IF;
END;
$$;
