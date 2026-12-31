# Rewario Stage 9.5.38 — Customer notification inbox write boundaries

## Scope

This stage narrows customer write access to the existing
`public.notification_inbox` table. Authenticated customers retain their
existing row-level SELECT/UPDATE policies, but can update only:

- `is_read`
- `read_at`
- `is_archived`
- `archived_at`

Notification ownership, title, message, category, action URL, job linkage and
related-entity references remain server-managed. Anonymous users receive no
inbox update access.

## Compatibility

The migration is forward-only and does not create a second inbox or alter
notification delivery, consent, gift, payment or provider state. Existing
RLS policies remain in force; column grants add a second, independent
restriction on which fields a customer may modify.

## Verification

The PostgreSQL 16 CI workflow applies migration 043 twice and checks the
column-level privilege boundary. The test confirms permitted read/archive
state columns remain writable while protected content and ownership columns
are not writable by authenticated users; anonymous users cannot update inbox
rows.

## Not performed

No migration was applied to the live Supabase project. No production
deployment, provider activation or customer notification was performed.
