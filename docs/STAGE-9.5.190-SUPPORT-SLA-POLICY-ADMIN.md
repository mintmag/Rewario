# Stage 9.5.190 — Support SLA policy administration

The global Super Admin can now create, update, activate and deactivate SLA policies through a single atomic database operation. Policy changes are idempotent and recorded in both central audit and administrative activity logs. The RPC rejects invalid regional scopes, unsupported categories, invalid priorities, and resolution durations shorter than response durations.

Policy administration is deliberately restricted to the global Super Admin in this first release. Existing ticket SLA snapshots remain unchanged when a policy is edited or deactivated. A trusted staff UI/API is the next integration step.

This migration does not add a scheduler, breach monitor, business-hours calendars or pause/resume accounting.
