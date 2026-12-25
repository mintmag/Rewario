# Stage 9.5.197 — Configurable SLA warning thresholds and pre-breach notifications

## Delivered
- Added private, RLS-protected warning policies for first-response and resolution deadlines.
- Default thresholds are 15 SLA-clock minutes for first response and 60 SLA-clock minutes for resolution. Both can be disabled or changed by the global Super Admin.
- Added a bounded (500-ticket), transaction-locked, manually invoked warning sweep with durable event-based deduplication.
- Business-minute warning calculations use the ticket's regional support calendar, including configured working hours, breaks and holiday overrides. Resolution warnings are suppressed while the ticket is waiting for the customer; first-response warnings continue independently.
- Added idempotent in-app notifications to active assigned staff, active team members, team leads and global Super Admins according to policy flags. Ticket customers are excluded.
- Policy changes and manual sweeps write central audit and administrative activity records.

## Operational boundaries
- The warning sweep is explicitly invoked by an authorized Super Admin through the existing admin support SLA endpoint. It is not automatically scheduled.
- The existing signed SLA scheduler remains inactive; no pg_cron/pg_net job, Vault secret or provider delivery was enabled.
- Warnings are in-app staff notifications only. No customer email, SMS, WhatsApp or voice delivery is initiated.
- No automatic ticket reassignment is performed.

## Verification
- SQL smoke: `tests/sql/091_support_sla_warning_thresholds_smoke.sql`
- Deno regression: `tests/admin/support-sla-warning-thresholds-regression.test.ts`
- Full clean migration bootstrap and production release smoke contract are run in CI.
