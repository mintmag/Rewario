# Stage 9.5.191 — Audited manual support SLA breach detection

The global Super Admin can run a bounded breach-detection sweep against ticket SLA snapshots. It marks overdue first-response and resolution targets, writes one case event for each newly detected breach, and records the run in both central and administrative audit logs. A 500-ticket batch limit and row-level skip-locked selection prevent one run from monopolising the queue. Repeated sweeps do not duplicate already-recorded breach events.

**This is a manual sweep, not automatic monitoring.** No pg_cron schedule or Edge Function scheduler has been enabled. Business-hours calendars, holidays, pause/resume accounting, automatic escalation and breach notifications remain future work. All durations continue to use calendar minutes.
