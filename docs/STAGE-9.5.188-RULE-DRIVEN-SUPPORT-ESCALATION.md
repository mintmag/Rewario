# Stage 9.5.188 — Rule-driven support escalation

## Scope

This stage adds a staff-only escalation action that reuses the regional escalation rules created in the regional support foundation. It does not create a second rules registry.

## Rule eligibility

The database selects one active rule matching the case's country, state, city, category and minimum priority. A rule becomes eligible after its configured elapsed-time threshold measured from ticket creation. When several rules are eligible, the highest escalation level is selected first, followed by the shortest threshold.

Each rule can route to an active support team, a configured administrator, or central support. Team destinations must be active and geographically compatible with the case. The database rejects a case if no unused eligible rule exists.

A rule is recorded once per case. A later escalation can use another eligible rule at a higher level. This is an elapsed-time rule; business-hours calendars and pause/resume accounting are not part of this stage.

## Security and consistency

- Authenticated staff only; the database checks Super Admin, scoped support-management permission, or active assigned-team lead membership.
- Terminal cases cannot be escalated.
- Expected updated_at prevents stale-case changes.
- Idempotency keys prevent duplicate history rows on request retries.
- The ticket update, assignment history, escalation history, case event and central audit records commit atomically.
- Escalation request idempotency records are RLS-protected and not directly readable by customers.
- The Edge Function rate-limits requests and never accepts a destination from the browser; the database selects the destination from the active rule.

## Operations

The support desk exposes an escalation reason field. The server confirms eligibility and returns a safe result. Rules remain disabled until an administrator configures them as active. This stage does not automatically run a background escalation scheduler.

## Files

- supabase/migrations/082_rule_driven_support_escalation.sql
- supabase/functions/admin-support-escalation/index.ts
- admin/support/support.js
- tests/sql/082_rule_driven_support_escalation_smoke.sql
- tests/admin/support-escalation-regression.test.ts

The migration is included in the clean local Supabase bootstrap. Hosted migration and production activation remain deferred.
