# Stage 9.5.186 — Staff support-case actions

## Delivered
- Added authenticated staff actions for customer-visible replies, private internal notes, case status and priority.
- Every action runs through one atomic database function with an idempotency key, canonical payload hash and expected case version.
- Staff-management permission is checked in the database. Non-Super-Admin staff must also belong to an active support team and have an active assignment to the case or its team.
- The sole global Super Admin retains platform-wide support access.
- Public replies are written as customer-visible support messages and update first/last agent response timestamps. Private notes are flagged as internal and remain excluded from customer message policies.
- Status and priority changes append support-ticket events.
- All staff actions append both an immutable central audit record and an administrative activity record in the same database transaction.
- Closed cases must be reopened before a public staff reply. Cancelled cases cannot be changed.
- The support workspace now exposes reply, private-note, status and priority controls only when the queue confirms management permission.

## Explicit boundaries
- Assignment and team reassignment, formal escalation rules, SLA scheduling and regional contact editing remain separate follow-on workflows.
- This stage does not change customer balances, issue refunds, approve fulfilment, or send an external message through WhatsApp, SMS or email.
- No internal note is returned by customer-facing support APIs.
- The action idempotency table is private and directly immutable; the database function is executable only by the trusted service role.
- The supplier procurement migration now preserves earlier supplier evidence and agreement event types. Its CI regression check guards that compatibility.

## Verification and release boundary
- Added Deno regression coverage and a PostgreSQL privilege smoke test.
- Added the new migration to the clean local Supabase bootstrap and advanced its expected migration count to 80.
- The migration is not applied to the hosted Supabase project. No merge or deployment has occurred.
