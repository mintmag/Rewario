# Stage 9.5.194 — Super Admin SLA clock-mode controls

## Delivered

- Added migration 088 with an atomic wrapper around the existing support SLA policy manager.
- The wrapper accepts only `calendar_minutes` or `business_minutes`.
- The existing manager remains responsible for global Super Admin authorization, policy validation, idempotency and the main policy audit.
- Clock-mode changes are written in the same database transaction and receive their own central audit and administrative activity record.
- The enriched result is persisted in the existing idempotency ledger, so retries return the original result without duplicating the clock-mode audit.
- The Super Admin policy editor exposes the mode and policy cards display it.
- Existing policies remain `calendar_minutes` unless a Super Admin explicitly changes them.
- Existing ticket SLA snapshots and due dates are not rewritten when a policy is edited; the selected mode applies to newly created tickets.

## Business-time requirements

A policy using business minutes requires each new ticket to have an active, support-enabled regional operating calendar. The migration 087 deadline calculator applies the region's timezone, weekly opening hours, configured break and most-specific active holiday override. If the required regional calendar is unavailable, ticket creation fails closed rather than silently using calendar time.

## Not activated

No hosted Supabase migration, Edge Function deployment, scheduler configuration, cron job, or provider activation is performed by this stage.
