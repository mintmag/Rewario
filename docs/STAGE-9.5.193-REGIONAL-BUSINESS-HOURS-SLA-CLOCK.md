# Stage 9.5.193 — Regional business-hours SLA clocks

## Scope

- Adds an explicit `sla_clock_mode` to SLA policies: `calendar_minutes` (default) or `business_minutes`.
- Snapshots the selected mode, regional calendar ID and time zone on each ticket SLA.
- Business-minute deadlines use the ticket's active regional support calendar.
- Weekly operating hours, configured breaks and the most-specific active holiday override are applied.
- Holiday precedence is city, then state, then country. A full-day closure removes that date's working interval; reduced/special hours replace the weekly interval for that date.
- Calendar-minute policies preserve the existing elapsed-time calculation.

## Safety and behavior

- Existing policies and existing ticket snapshots remain calendar-minute based.
- A business-minute policy requires a ticket linked to an active regional operating setting with support enabled and a valid IANA time zone. Ticket creation fails closed if that required calendar is missing.
- Missing weekly hours are treated as closed days.
- The calculation is bounded to ten years and fails explicitly if the configured calendar cannot satisfy the requested duration.
- This stage computes the due timestamps at ticket creation. It does not yet provide the Super Admin policy editor controls for selecting the clock mode, nor does it yet implement live pause/resume for customer-waiting statuses, calendar-change recalculation, or retroactive changes. Those are separate follow-up stages.
- No hosted database migration, scheduler activation, cron job or provider activation is performed.

## Validation

`tests/sql/087_regional_business_hours_sla_clock_smoke.sql` verifies a business-minute ticket spanning a configured break and a full-day holiday closure in the Africa/Lagos time zone.
