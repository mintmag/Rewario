# Stage 9.5.198 — Support SLA performance reporting

## Delivered
- Added a global Super Admin-only, read-only aggregate SLA report, bounded to a maximum 90-day period.
- Added summary metrics for ticket volume, SLA-tracked tickets, first-response and resolution breaches, average response/resolution minutes, currently open tickets, active customer-wait pauses and pre-breach warnings.
- Added a daily ticket and breach trend, with dates displayed in Africa/Lagos time.
- Added reporting indexes for ticket creation dates and SLA event lookups.
- Added a private Edge Function endpoint with authentication, global Super Admin role enforcement, rate limiting, strict date validation and no-store responses.
- Added report controls to the support administration workspace.

## Privacy and scope
- The report returns aggregate counts and averages only. It does not return customer names, account identifiers, ticket message bodies or private notes.
- Regional support agents and team leads cannot access the platform-wide report.
- The report is read-only and does not modify tickets, policies, notifications or assignments.

## Verification
- SQL smoke: `tests/sql/092_support_sla_performance_reporting_smoke.sql`
- Deno regression: `tests/admin/support-sla-performance-report-regression.test.ts`
- Full clean migration bootstrap includes migration 092 and the SQL smoke.
