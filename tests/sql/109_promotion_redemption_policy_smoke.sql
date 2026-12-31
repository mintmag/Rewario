-- Migration 109 regression: promotion redemption customer SELECT scope.
DO $test$
DECLARE
  v_policy_count INTEGER;
  v_policy_roles TEXT[];
  v_policy_qual TEXT;
BEGIN
  SELECT count(*) INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'promotion_redemptions'
    AND cmd = 'SELECT'
    AND 'authenticated' = ANY(roles);

  IF v_policy_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one authenticated SELECT policy for promotion_redemptions; found %', v_policy_count;
  END IF;

  SELECT roles, qual INTO v_policy_roles, v_policy_qual
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'promotion_redemptions'
    AND policyname = 'promotion_redemptions_select_customer_scope'
    AND cmd = 'SELECT';

  IF v_policy_roles IS NULL
     OR NOT ('authenticated' = ANY(v_policy_roles))
     OR position('auth.uid()' IN coalesce(v_policy_qual, '')) = 0
     OR position('corporate_members' IN coalesce(v_policy_qual, '')) = 0
     OR position('member_status' IN coalesce(v_policy_qual, '')) = 0
     OR position(' OR ' IN coalesce(v_policy_qual, '')) = 0 THEN
    RAISE EXCEPTION 'Consolidated policy does not preserve both owner and active corporate-member access paths.';
  END IF;

  IF NOT (SELECT relrowsecurity
          FROM pg_catalog.pg_class
          WHERE oid = 'public.promotion_redemptions'::regclass) THEN
    RAISE EXCEPTION 'RLS must remain enabled on promotion_redemptions.';
  END IF;
END;
$test$;
