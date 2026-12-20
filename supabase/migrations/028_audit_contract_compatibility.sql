-- ============================================================
-- REWARIO
-- STAGE 9.5.25
-- MIGRATION 028
-- AUDIT CONTRACT COMPATIBILITY
--
-- Purpose:
-- Align the persistent audit_logs enum constraints with the
-- canonical TypeScript audit model while preserving legacy
-- values already accepted by migration 022.
--
-- This is a forward migration. Do not edit migration 022.
-- ============================================================

BEGIN;


-- ============================================================
-- 1. EVENT CATEGORY CONTRACT
-- ============================================================

ALTER TABLE public.audit_logs
    DROP CONSTRAINT IF EXISTS audit_logs_event_category_check;

ALTER TABLE public.audit_logs
    ADD CONSTRAINT audit_logs_event_category_check_v2
    CHECK (
        event_category IN (
            -- Legacy database values
            'financial',
            'gift',
            'redemption',
            'marketplace',
            'merchant',
            'surprise',
            'delivery',
            'partner_service',
            'corporate',
            'reward',
            'support',
            'notification',
            'administration',
            'security',
            'authentication',
            'system',
            'integration',
            'other',

            -- Canonical shared TypeScript audit categories
            'authorization',
            'customer',
            'gift_redemption',
            'order',
            'payment',
            'wallet',
            'ledger',
            'refund',
            'supplier',
            'partner',
            'settlement',
            'procurement',
            'printing',
            'packaging',
            'media',
            'ai',
            'pricing',
            'promotion',
            'rewards',
            'referral',
            'location'
        )
    ) NOT VALID;

ALTER TABLE public.audit_logs
    VALIDATE CONSTRAINT audit_logs_event_category_check_v2;


-- ============================================================
-- 2. ACTOR TYPE CONTRACT
-- ============================================================

ALTER TABLE public.audit_logs
    DROP CONSTRAINT IF EXISTS audit_logs_actor_type_check;

ALTER TABLE public.audit_logs
    ADD CONSTRAINT audit_logs_actor_type_check_v2
    CHECK (
        actor_type IN (
            -- Legacy database values
            'customer',
            'admin',
            'staff',
            'merchant',
            'partner',
            'service',
            'system',
            'provider',
            'anonymous',

            -- Canonical shared TypeScript audit actor types
            'super_admin',
            'supplier'
        )
    ) NOT VALID;

ALTER TABLE public.audit_logs
    VALIDATE CONSTRAINT audit_logs_actor_type_check_v2;


-- ============================================================
-- 3. OUTCOME / RESULT CONTRACT
-- ============================================================

ALTER TABLE public.audit_logs
    DROP CONSTRAINT IF EXISTS audit_logs_result_check;

ALTER TABLE public.audit_logs
    ADD CONSTRAINT audit_logs_result_check_v2
    CHECK (
        result IN (
            -- Legacy database values
            'success',
            'failure',
            'denied',
            'pending',
            'reversed',
            'partially_completed',

            -- Canonical shared TypeScript audit outcomes
            'cancelled'
        )
    ) NOT VALID;

ALTER TABLE public.audit_logs
    VALIDATE CONSTRAINT audit_logs_result_check_v2;


-- ============================================================
-- 4. CONTRACT DOCUMENTATION
-- ============================================================

COMMENT ON CONSTRAINT audit_logs_event_category_check_v2
ON public.audit_logs IS
'Accepts legacy audit event categories and the canonical shared TypeScript AuditCategory vocabulary.';

COMMENT ON CONSTRAINT audit_logs_actor_type_check_v2
ON public.audit_logs IS
'Accepts legacy audit actor types and the canonical shared TypeScript AuditActorType vocabulary.';

COMMENT ON CONSTRAINT audit_logs_result_check_v2
ON public.audit_logs IS
'Accepts legacy audit results and the canonical shared TypeScript AuditOutcome vocabulary.';


-- ============================================================
-- 5. STRUCTURAL VERIFICATION
-- ============================================================

DO $$
DECLARE
    v_missing INTEGER;
BEGIN
    SELECT COUNT(*)
    INTO v_missing
    FROM (
        VALUES
            ('audit_logs_event_category_check_v2'),
            ('audit_logs_actor_type_check_v2'),
            ('audit_logs_result_check_v2')
    ) AS expected(constraint_name)
    WHERE NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint c
        JOIN pg_catalog.pg_class t
          ON t.oid = c.conrelid
        JOIN pg_catalog.pg_namespace n
          ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname = 'audit_logs'
          AND c.conname = expected.constraint_name
          AND c.contype = 'c'
          AND c.convalidated
    );

    IF v_missing > 0 THEN
        RAISE EXCEPTION
            'Migration 028 verification failed: % audit contract constraints are missing or unvalidated.',
            v_missing;
    END IF;

    RAISE NOTICE
        'Migration 028 verification passed: audit category, actor and outcome contracts are aligned.';
END;
$$;


COMMIT;


-- ============================================================
-- END OF MIGRATION 028
-- ============================================================
