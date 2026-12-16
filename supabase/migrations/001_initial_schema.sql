
-- ============================================================
-- REWARIO
-- MIGRATION 001: INITIAL DATABASE FOUNDATION
-- ============================================================
--
-- Establishes the foundational database environment used by
-- subsequent Rewario database migrations.
--
-- Components:
-- 1. Restricted internal schema.
-- 2. Internal schema access permissions.
-- 3. Reusable updated_at trigger function.
--
-- ============================================================


-- ============================================================
-- 1. CREATE INTERNAL DATABASE SCHEMA
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private;


-- ============================================================
-- 2. RESTRICT ACCESS TO INTERNAL SCHEMA
-- ============================================================

REVOKE ALL ON SCHEMA private FROM PUBLIC;

REVOKE ALL ON SCHEMA private FROM anon;

REVOKE ALL ON SCHEMA private FROM authenticated;

GRANT USAGE ON SCHEMA private TO service_role;


-- ============================================================
-- 3. CREATE REUSABLE UPDATED_AT TRIGGER FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $function$

BEGIN

    NEW.updated_at = pg_catalog.now();

    RETURN NEW;

END;

$function$;


-- ============================================================
-- 4. RESTRICT DIRECT FUNCTION ACCESS
-- ============================================================

REVOKE ALL ON FUNCTION private.set_updated_at()
FROM PUBLIC;

REVOKE ALL ON FUNCTION private.set_updated_at()
FROM anon;

REVOKE ALL ON FUNCTION private.set_updated_at()
FROM authenticated;

GRANT EXECUTE ON FUNCTION private.set_updated_at()
TO service_role;


-- ============================================================
-- 5. DOCUMENT DATABASE FOUNDATION
-- ============================================================

COMMENT ON SCHEMA private IS
'Restricted internal schema for Rewario database operations and helper functions.';

COMMENT ON FUNCTION private.set_updated_at() IS
'Reusable trigger function that automatically updates updated_at timestamps on modified records.';


-- ============================================================
-- END OF MIGRATION 001
-- ============================================================

