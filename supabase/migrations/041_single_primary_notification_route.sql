-- ============================================================
-- REWARIO
-- STAGE 9.5.36
-- MIGRATION 041 — SINGLE PRIMARY NOTIFICATION ROUTE INVARIANT
--
-- Enforces one primary provider configuration per country, channel
-- and environment. Provider fallback must always be an explicit
-- routing change, never an implicit worker decision.
-- ============================================================

BEGIN;

DO $verification$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.notification_provider_configs
        WHERE is_primary = TRUE
        GROUP BY country_code, channel, environment
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Migration 041 blocked: multiple primary providers exist for the same country, channel and environment. Resolve routing explicitly before applying.';
    END IF;
END;
$verification$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_provider_single_primary_route
ON public.notification_provider_configs (country_code, channel, environment)
WHERE is_primary = TRUE;

COMMENT ON INDEX public.idx_notification_provider_single_primary_route IS
'Guarantees at most one primary notification provider route per country, channel and environment. Provider failover requires an explicit configuration change.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 041
-- ============================================================
