-- Stage 9.5.38 inbox write-boundary regression test.
-- Run after migration 043 in the isolated notification CI database.

DO $test$
DECLARE
    v_rls_enabled BOOLEAN;
    v_policy_count INTEGER;
BEGIN
    SELECT c.relrowsecurity INTO v_rls_enabled
    FROM pg_catalog.pg_class c
    WHERE c.oid = 'public.notification_inbox'::regclass;

    SELECT COUNT(*) INTO v_policy_count
    FROM pg_catalog.pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = 'notification_inbox'
      AND p.policyname IN ('notification_inbox_select_own', 'notification_inbox_update_own');

    IF v_rls_enabled IS NOT TRUE OR v_policy_count <> 2 THEN
        RAISE EXCEPTION 'Inbox row-level security or own-row policies were not preserved.';
    END IF;

    IF NOT pg_catalog.has_table_privilege(
        'authenticated',
        'public.notification_inbox',
        'SELECT'
    ) THEN
        RAISE EXCEPTION 'Authenticated inbox SELECT was unexpectedly revoked.';
    END IF;

    IF pg_catalog.has_column_privilege('authenticated','public.notification_inbox','is_read','UPDATE') IS NOT TRUE
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','read_at','UPDATE') IS NOT TRUE
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','is_archived','UPDATE') IS NOT TRUE
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','archived_at','UPDATE') IS NOT TRUE
    THEN
        RAISE EXCEPTION 'Authenticated users cannot update all permitted inbox state columns.';
    END IF;

    IF pg_catalog.has_column_privilege('authenticated','public.notification_inbox','user_id','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','notification_job_id','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','title','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','message','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','category','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','action_url','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','related_entity_type','UPDATE')
       OR pg_catalog.has_column_privilege('authenticated','public.notification_inbox','related_entity_id','UPDATE')
    THEN
        RAISE EXCEPTION 'Authenticated users can update protected inbox content or references.';
    END IF;

    IF pg_catalog.has_table_privilege('anon','public.notification_inbox','UPDATE')
       OR pg_catalog.has_any_column_privilege('anon','public.notification_inbox','UPDATE')
    THEN
        RAISE EXCEPTION 'Anonymous users have inbox update privileges.';
    END IF;
END;
$test$;

SELECT 'Stage 9.5.38 notification inbox write-boundary tests passed.' AS result;
