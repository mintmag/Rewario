-- ============================================================
-- REWARIO
-- MIGRATION 023
-- DATABASE SECURITY POLICIES, ACCESS CONTROL
-- AND PROTECTION FRAMEWORK
-- ============================================================

-- IMPORTANT:
-- This migration strengthens the existing database security
-- baseline. It does not replace individual table policies.
--
-- RLS is enabled but NOT forced, so trusted database-owner
-- functions and existing SECURITY DEFINER operations can
-- continue to work according to PostgreSQL privilege rules.
--
-- Tables without applicable policies deny ordinary
-- anon/authenticated access by default.


-- ============================================================
-- 1. PROTECT THE PRIVATE SCHEMA
-- ============================================================

-- The private schema contains internal database functions.
-- Ordinary application roles must not access it directly.

REVOKE ALL ON SCHEMA private
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 2. ENABLE RLS ON ALL PUBLIC APPLICATION TABLES
-- ============================================================

DO $$
DECLARE
    v_table RECORD;
BEGIN
    FOR v_table IN
        SELECT
            n.nspname AS schema_name,
            c.relname AS table_name
        FROM pg_class c
        INNER JOIN pg_namespace n
            ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
    LOOP
        EXECUTE format(
            'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
            v_table.schema_name,
            v_table.table_name
        );

        RAISE NOTICE
            'Row Level Security enabled on %.%',
            v_table.schema_name,
            v_table.table_name;
    END LOOP;
END;
$$;


-- ============================================================
-- 3. REMOVE DANGEROUS DIRECT TABLE PRIVILEGES
-- ============================================================

-- Ordinary application roles must not be able to:
-- - truncate application tables;
-- - create triggers on application tables;
-- - create foreign-key references against application tables.
--
-- Existing SELECT, INSERT, UPDATE and DELETE privileges are
-- preserved here. Their effective access remains controlled
-- by the corresponding table grants and RLS policies.

REVOKE TRUNCATE, REFERENCES, TRIGGER
ON ALL TABLES IN SCHEMA public
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 4. PROTECT INTERNAL SCHEMA ACCESS
-- ============================================================

-- Prevent ordinary application roles from creating objects
-- inside the private schema.

REVOKE CREATE ON SCHEMA private
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 5. VERIFY RLS COVERAGE
-- ============================================================

DO $$
DECLARE
    v_unprotected_count INTEGER;
    v_unprotected_tables TEXT;
BEGIN
    SELECT
        COUNT(*),
        string_agg(
            format('%I.%I', n.nspname, c.relname),
            ', '
            ORDER BY c.relname
        )
    INTO
        v_unprotected_count,
        v_unprotected_tables
    FROM pg_class c
    INNER JOIN pg_namespace n
        ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND NOT c.relrowsecurity;

    IF v_unprotected_count > 0 THEN
        RAISE EXCEPTION
            'Security verification failed. Tables without RLS: %',
            v_unprotected_tables;
    END IF;

    RAISE NOTICE
        'Security verification passed: all public application tables have RLS enabled.';
END;
$$;


-- ============================================================
-- 6. IDENTIFY TABLES WITHOUT EXPLICIT POLICIES
-- ============================================================

-- A table with RLS enabled and no applicable policy denies
-- ordinary anon/authenticated access.
--
-- This report helps identify tables that still require
-- intentional policy review. It does not automatically create
-- permissive policies.

DO $$
DECLARE
    v_table RECORD;
BEGIN
    FOR v_table IN
        SELECT
            n.nspname AS schema_name,
            c.relname AS table_name
        FROM pg_class c
        INNER JOIN pg_namespace n
            ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND NOT c.relispartition
          AND c.relrowsecurity = TRUE
          AND NOT EXISTS (
              SELECT 1
              FROM pg_policy p
              WHERE p.polrelid = c.oid
          )
    LOOP
        RAISE NOTICE
            'RLS review required: %.% has no explicit policies and denies ordinary role access.',
            v_table.schema_name,
            v_table.table_name;
    END LOOP;
END;
$$;


-- ============================================================
-- 7. CONFIRM AUDIT TABLE PROTECTION
-- ============================================================

-- These tables must remain protected and append-only.
-- Their controlled SECURITY DEFINER functions are responsible
-- for creating new records.

ALTER TABLE public.audit_logs
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.security_events
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.administrative_activity_logs
    ENABLE ROW LEVEL SECURITY;


REVOKE INSERT, UPDATE, DELETE, TRUNCATE
ON TABLE
    public.audit_logs,
    public.security_events,
    public.administrative_activity_logs
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 8. CONFIRM AUDIT FUNCTION ACCESS
-- ============================================================

-- Audit recording functions remain callable only by the
-- trusted service_role.

REVOKE ALL ON FUNCTION public.append_audit_log(
    TEXT, TEXT, TEXT, UUID, TEXT, TEXT, JSONB,
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
    TEXT, TEXT, JSONB, TIMESTAMPTZ
)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.record_security_event(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, CHAR(2),
    TEXT, SMALLINT, JSONB, TEXT, TEXT, TIMESTAMPTZ
)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.record_admin_activity(
    UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT,
    BOOLEAN, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT,
    JSONB, TIMESTAMPTZ
)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION public.append_audit_log(
    TEXT, TEXT, TEXT, UUID, TEXT, TEXT, JSONB,
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT,
    TEXT, TEXT, JSONB, TIMESTAMPTZ
)
TO service_role;

GRANT EXECUTE ON FUNCTION public.record_security_event(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, CHAR(2),
    TEXT, SMALLINT, JSONB, TEXT, TEXT, TIMESTAMPTZ
)
TO service_role;

GRANT EXECUTE ON FUNCTION public.record_admin_activity(
    UUID, TEXT, JSONB, TEXT, TEXT, TEXT, TEXT,
    BOOLEAN, TEXT, TEXT, JSONB, JSONB, TEXT, TEXT,
    JSONB, TIMESTAMPTZ
)
TO service_role;


-- ============================================================
-- 9. SECURITY DOCUMENTATION
-- ============================================================

COMMENT ON SCHEMA private IS
'Internal Rewario database schema. Direct access is restricted. Internal functions are invoked through authorised database operations.';


-- ============================================================
-- 10. FINAL SECURITY NOTICE
-- ============================================================

DO $$
BEGIN
    RAISE NOTICE
        'Rewario migration 023 completed: public application tables have RLS enabled, dangerous direct table privileges have been revoked, and audit-table protections have been reinforced.';

    RAISE NOTICE
        'Important: RLS enablement does not replace policy review. Verify every customer, merchant, staff, partner and administrator access path before production deployment.';
END;
$$;


-- ============================================================
-- END OF MIGRATION 023
-- ============================================================
