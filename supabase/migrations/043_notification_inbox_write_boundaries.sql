-- ============================================================
-- REWARIO
-- STAGE 9.5.38
-- MIGRATION 043 — CUSTOMER NOTIFICATION INBOX WRITE BOUNDARIES
--
-- Customers may read their own inbox rows and change only read/archive
-- state. They cannot rewrite notification content, ownership, links or
-- related-entity references through the table API.
-- ============================================================

BEGIN;

-- Migration 019 granted table-wide UPDATE. Replace that broad grant with
-- column-level privileges; RLS continues to restrict rows to auth.uid().
REVOKE UPDATE ON TABLE public.notification_inbox
FROM PUBLIC, anon, authenticated;

GRANT UPDATE (
    is_read,
    read_at,
    is_archived,
    archived_at
)
ON TABLE public.notification_inbox
TO authenticated;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_table_privilege(
        'authenticated',
        'public.notification_inbox',
        'SELECT'
    ) THEN
        RAISE EXCEPTION 'Migration 043 verification failed: authenticated users must retain inbox SELECT.';
    END IF;

    IF pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'title',
        'UPDATE'
    ) OR pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'message',
        'UPDATE'
    ) OR pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'user_id',
        'UPDATE'
    ) OR pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'action_url',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION 'Migration 043 verification failed: authenticated users can modify protected inbox content or ownership.';
    END IF;

    IF NOT pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'is_read',
        'UPDATE'
    ) OR NOT pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'read_at',
        'UPDATE'
    ) OR NOT pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'is_archived',
        'UPDATE'
    ) OR NOT pg_catalog.has_column_privilege(
        'authenticated',
        'public.notification_inbox',
        'archived_at',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION 'Migration 043 verification failed: authenticated users cannot update inbox read/archive state.';
    END IF;

    IF pg_catalog.has_table_privilege(
        'anon',
        'public.notification_inbox',
        'UPDATE'
    ) OR pg_catalog.has_any_column_privilege(
        'anon',
        'public.notification_inbox',
        'UPDATE'
    ) THEN
        RAISE EXCEPTION 'Migration 043 verification failed: anonymous users have inbox update privileges.';
    END IF;
END;
$verification$;

COMMENT ON TABLE public.notification_inbox IS
'Customer-facing in-app notification history. Authenticated users may read only their own rows and update only read/archive state; content and ownership are server-managed.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 043
-- ============================================================
