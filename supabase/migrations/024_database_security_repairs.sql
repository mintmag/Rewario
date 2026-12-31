
-- ============================================================
-- REWARIO
-- MIGRATION 024
-- DATABASE SECURITY CORRECTIONS
-- ============================================================
--
-- Purpose:
-- 1. Restore the required private-schema USAGE permission
--    for trusted Supabase service_role operations.
-- 2. Keep CREATE permission restricted.
-- 3. Enable RLS on all public application tables,
--    including child partition tables.
-- 4. Verify the required permissions and RLS coverage.
--
-- This migration preserves existing tables, records,
-- functions, triggers, policies and financial balances.
--
-- ============================================================


-- ============================================================
-- 1. RESTORE RESTRICTED PRIVATE SCHEMA ACCESS
-- ============================================================

-- Remove existing schema privileges first.
-- This prevents unintended inherited permissions.

REVOKE ALL ON SCHEMA private
FROM PUBLIC, anon, authenticated, service_role;


-- Trusted backend operations require schema USAGE
-- to resolve and execute authorised private functions.

GRANT USAGE ON SCHEMA private
TO service_role;


-- No application role, including service_role,
-- may create objects in the private schema.

REVOKE CREATE ON SCHEMA private
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 2. VERIFY INTERNAL ROLE FUNCTION ACCESS
-- ============================================================

-- Migration 003 created this function and granted
-- EXECUTE permission to service_role.
--
-- We verify that the function still exists and that
-- service_role retains the required EXECUTE privilege.

DO $$
DECLARE
    v_function_oid REGPROCEDURE;
BEGIN

    v_function_oid := pg_catalog.to_regprocedure(
        'private.user_has_role(uuid,text,text,text)'
    );

    IF v_function_oid IS NULL THEN
        RAISE EXCEPTION
            'Security correction failed: private.user_has_role(uuid,text,text,text) does not exist.';
    END IF;

    IF NOT pg_catalog.has_schema_privilege(
        'service_role',
        'private',
        'USAGE'
    ) THEN
        RAISE EXCEPTION
            'Security correction failed: service_role lacks USAGE on private schema.';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        v_function_oid,
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION
            'Security correction failed: service_role lacks EXECUTE on private.user_has_role.';
    END IF;

    RAISE NOTICE
        'Private schema access verification passed.';

END;
$$;


-- ============================================================
-- 3. ENABLE RLS ON ALL PUBLIC APPLICATION TABLES
-- ============================================================

-- Include:
--   relkind = r: ordinary tables and partition children
--   relkind = p: partitioned parent tables
--
-- Child partitions are included deliberately.
-- Direct access to a child partition must not escape
-- the intended RLS protection.

DO $$
DECLARE
    v_table RECORD;
BEGIN

    FOR v_table IN

        SELECT
            n.nspname AS schema_name,
            c.relname AS table_name

        FROM pg_catalog.pg_class AS c

        INNER JOIN pg_catalog.pg_namespace AS n
            ON n.oid = c.relnamespace

        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')

    LOOP

        EXECUTE pg_catalog.format(
            'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
            v_table.schema_name,
            v_table.table_name
        );

        RAISE NOTICE
            'RLS enabled on %.%',
            v_table.schema_name,
            v_table.table_name;

    END LOOP;

END;
$$;


-- ============================================================
-- 4. VERIFY PRIVATE SCHEMA PERMISSIONS
-- ============================================================

DO $$
BEGIN

    -- Trusted backend must have schema USAGE.

    IF NOT pg_catalog.has_schema_privilege(
        'service_role',
        'private',
        'USAGE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: service_role does not have private schema USAGE.';

    END IF;


    -- Trusted backend must not have schema CREATE.

    IF pg_catalog.has_schema_privilege(
        'service_role',
        'private',
        'CREATE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: service_role unexpectedly has CREATE on private schema.';

    END IF;


    -- Anonymous users must not access the private schema.

    IF pg_catalog.has_schema_privilege(
        'anon',
        'private',
        'USAGE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: anon unexpectedly has private schema USAGE.';

    END IF;


    -- Authenticated users must not access the private schema.

    IF pg_catalog.has_schema_privilege(
        'authenticated',
        'private',
        'USAGE'
    ) THEN

        RAISE EXCEPTION
            'Verification failed: authenticated unexpectedly has private schema USAGE.';

    END IF;


    RAISE NOTICE
        'Private schema permission verification passed.';

END;
$$;


-- ============================================================
-- 5. VERIFY RLS COVERAGE
-- ============================================================

DO $$
DECLARE
    v_unprotected_count INTEGER;
    v_unprotected_tables TEXT;
BEGIN

    SELECT
        pg_catalog.count(*)::INTEGER,

        pg_catalog.string_agg(
            pg_catalog.format(
                '%I.%I',
                n.nspname,
                c.relname
            ),
            ', '
            ORDER BY c.relname
        )

    INTO
        v_unprotected_count,
        v_unprotected_tables

    FROM pg_catalog.pg_class AS c

    INNER JOIN pg_catalog.pg_namespace AS n
        ON n.oid = c.relnamespace

    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND c.relrowsecurity = FALSE;


    IF v_unprotected_count > 0 THEN

        RAISE EXCEPTION
            'RLS verification failed. Tables without RLS: %',
            v_unprotected_tables;

    END IF;


    RAISE NOTICE
        'RLS verification passed for all public tables and partition children.';

END;
$$;


-- ============================================================
-- 6. DOCUMENT THE SECURITY CORRECTION
-- ============================================================

COMMENT ON SCHEMA private IS
'Restricted internal Rewario schema. Only trusted backend operations receive USAGE. CREATE access is prohibited for application roles.';


-- ============================================================
-- 7. COMPLETION NOTICE
-- ============================================================

DO $$
BEGIN

    RAISE NOTICE
        'REWARIO MIGRATION 024 COMPLETED SUCCESSFULLY.';

    RAISE NOTICE
        'Private schema access restored for service_role without CREATE permission.';

    RAISE NOTICE
        'RLS enabled and verified across public tables, including child partitions.';

END;
$$;


-- ============================================================
-- END OF MIGRATION 024
-- ============================================================

