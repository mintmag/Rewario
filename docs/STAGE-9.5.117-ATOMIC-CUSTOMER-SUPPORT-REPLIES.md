# Stage 9.5.117 — Atomic customer support replies

- Added migration 060 with a service-role-only atomic reply RPC.
- The RPC locks the ticket row, verifies the ticket belongs to the verified customer, rejects closed/cancelled cases, appends a customer-visible message and event, and reopens resolved cases.
- Added authenticated and rate-limited `support-ticket-messages` Edge Function.
- Added browser reply service and reply forms to each customer support case.
- Internal notes remain excluded from customer case history; customers cannot write directly to message or event tables.
- Added SQL security smoke test and clean local Supabase bootstrap step.
- No staff reply interface, assignment, SLA, external channel or production activation is included in this stage.
