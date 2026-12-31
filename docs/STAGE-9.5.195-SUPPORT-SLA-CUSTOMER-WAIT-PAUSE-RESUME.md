# Stage 9.5.195 — Audited customer-waiting SLA pause/resume

## Behaviour

- Only the resolution SLA pauses while a ticket is in `waiting_for_customer`.
- First-response deadlines are never paused.
- `waiting_for_internal_team` does not pause the resolution clock.
- The pause begins only when the resolution SLA is still open and its deadline has not already passed.
- Leaving `waiting_for_customer` closes the pause and resumes the resolution deadline.
- Calendar-minute policies extend by elapsed pause time.
- Business-minute policies preserve the remaining working time using the ticket's regional schedule, break and holiday overrides. The remaining working time is rounded up to the nearest whole minute because policy durations are configured in whole minutes. If a region is retired while a case is paused, resume remains available and uses a conservative elapsed-time extension rather than blocking the ticket status change.
- A deadline that was already due before the pause is not rescued by moving the ticket into a waiting state.
- Pause history is private, RLS-enabled, and records start, resume, clock mode and elapsed durations.

## Audit

Each pause and resume writes a support ticket event, a system-attributed central audit record and an administrative activity record. It does not impersonate a staff member. Existing staff status actions remain the source of the human actor audit.

## Not activated

This stage does not enable or deploy a hosted scheduler, migrate the hosted Supabase project, or change provider activation.
