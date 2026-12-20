-- Rewario public-schema default-privilege regression test.
-- Run only after the hardening migration, against a disposable local Supabase DB.
-- This test creates and drops probe objects as the migration owner (postgres).

DO $default_privileges$
DECLARE
  v_table CONSTANT TEXT := 'public.__rewario_default_acl_probe';
  v_sequence CONSTANT TEXT := 'public.__rewario_default_acl_probe_seq';
  v_function CONSTANT TEXT := 'public.__rewario_default_acl_probe_fn()';
  v_role TEXT;
  v_public_execute BOOLEAN;
  v_trigger_public_execute BOOLEAN;
  v_trigger_country CHAR(2);
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Default-privilege probe must run as postgres; current_user is %.',
      current_user;
  END IF;

  EXECUTE 'CREATE TABLE ' || v_table || ' (id BIGINT)';
  EXECUTE 'CREATE SEQUENCE ' || v_sequence;
  EXECUTE 'CREATE FUNCTION public.__rewario_default_acl_probe_fn() RETURNS INTEGER LANGUAGE SQL IMMUTABLE SET search_path = '''' AS $fn$ SELECT 1 $fn$';

  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF pg_catalog.has_table_privilege(v_role, v_table, 'SELECT')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'INSERT')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'UPDATE')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'DELETE')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'TRUNCATE')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'REFERENCES')
       OR pg_catalog.has_table_privilege(v_role, v_table, 'TRIGGER') THEN
      RAISE EXCEPTION
        'Unexpected default table privilege for role %.',
        v_role;
    END IF;

    IF pg_catalog.has_sequence_privilege(v_role, v_sequence, 'USAGE')
       OR pg_catalog.has_sequence_privilege(v_role, v_sequence, 'SELECT')
       OR pg_catalog.has_sequence_privilege(v_role, v_sequence, 'UPDATE') THEN
      RAISE EXCEPTION
        'Unexpected default sequence privilege for role %.',
        v_role;
    END IF;

    IF pg_catalog.has_function_privilege(v_role, v_function, 'EXECUTE') THEN
      RAISE EXCEPTION
        'Unexpected default function EXECUTE privilege for role %.',
        v_role;
    END IF;
  END LOOP;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
    ) AS acl
    WHERE p.oid = pg_catalog.to_regprocedure(v_function)
      AND acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) INTO v_public_execute;

  IF v_public_execute THEN
    RAISE EXCEPTION
      'PUBLIC unexpectedly retains default EXECUTE on postgres-created functions.';
  END IF;


  -- Migration 047's SECURITY DEFINER trigger helper must not be
  -- directly executable by API roles. The corrective migration
  -- must revoke its default PUBLIC grant without breaking trigger use.
  IF pg_catalog.to_regprocedure('public.set_gift_redemption_order_country()') IS NULL THEN
    RAISE EXCEPTION
      'Expected redemption country trigger function is missing.';
  END IF;

  IF pg_catalog.has_function_privilege('anon', 'public.set_gift_redemption_order_country()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.set_gift_redemption_order_country()', 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', 'public.set_gift_redemption_order_country()', 'EXECUTE') THEN
    RAISE EXCEPTION
      'Redemption country SECURITY DEFINER trigger function retains an unintended API/backend EXECUTE grant.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
    ) AS acl
    WHERE p.oid = pg_catalog.to_regprocedure(
      'public.set_gift_redemption_order_country()'
    )
      AND acl.grantee = 0
      AND acl.privilege_type = 'EXECUTE'
  ) INTO v_trigger_public_execute;

  IF v_trigger_public_execute THEN
    RAISE EXCEPTION
      'PUBLIC unexpectedly retains EXECUTE on the redemption country SECURITY DEFINER trigger function.';
  END IF;

  -- Exercise the trigger after revoking direct EXECUTE. A disposable
  -- temporary table avoids creating a real redemption order or debiting value.
  EXECUTE 'CREATE TEMP TABLE __rewario_trigger_acl_probe (
    option_id UUID NOT NULL,
    country_code CHAR(2) NOT NULL
  ) ON COMMIT DROP';

  EXECUTE 'CREATE TRIGGER __rewario_trigger_acl_probe_country
    BEFORE INSERT OR UPDATE OF option_id, country_code
    ON pg_temp.__rewario_trigger_acl_probe
    FOR EACH ROW
    EXECUTE FUNCTION public.set_gift_redemption_order_country()';

  INSERT INTO pg_temp.__rewario_trigger_acl_probe (option_id, country_code)
  SELECT id, 'ZZ'
  FROM public.gift_redemption_options
  WHERE option_code = 'airtime_ng';

  SELECT country_code
  INTO v_trigger_country
  FROM pg_temp.__rewario_trigger_acl_probe
  LIMIT 1;

  IF NOT FOUND OR v_trigger_country <> 'NG' THEN
    RAISE EXCEPTION
      'Redemption country trigger did not execute correctly after direct EXECUTE was revoked; observed country %.',
      v_trigger_country;
  END IF;

  DROP TABLE pg_temp.__rewario_trigger_acl_probe;

  EXECUTE 'DROP FUNCTION ' || v_function;
  EXECUTE 'DROP SEQUENCE ' || v_sequence;
  EXECUTE 'DROP TABLE ' || v_table;

  RAISE NOTICE
    'Public default-privilege regression test passed for anon, authenticated, service_role and PUBLIC.';
END;
$default_privileges$;
