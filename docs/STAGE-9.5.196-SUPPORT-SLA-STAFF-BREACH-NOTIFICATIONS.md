# Stage 9.5.196 — Staff-only support SLA breach notifications

## Delivered

- Added a private support SLA notification policy table with separate controls for first-response and resolution breach events.
- Both breach policies default to enabled for in-app staff oversight.
- Added source_event_id to notification_inbox and a partial unique index on (source_event_id, user_id). Replaying the same support event cannot create duplicate inbox entries for the same staff member.
- Added a hardened trigger that listens only for the two immutable SLA breach event types.
- Recipients are drawn only from the active assigned support individual, active members of the assigned team, active team leads, and global Super Admin roles, subject to policy flags.
- Customer ticket owners are deliberately excluded. This is an internal queue alert, not a customer communication.
- Notifications link to the staff support queue and contain the ticket reference, not customer contact data.
- The trigger function uses SECURITY DEFINER, an empty search path, and has direct execution revoked from client roles.

## Operational boundaries

- Both the manual Super Admin sweep and signed scheduled monitor write support-ticket breach events; the trigger serves both detection paths without duplicating sweep logic.
- The signed scheduler receiver remains inactive until separately approved and configured.
- No customer email, SMS, WhatsApp, voice call, or external provider is activated by this stage.
- No automatic ticket reassignment is performed. Existing escalation rules and audited assignment operations remain authoritative; future automation must be explicitly configured and separately audited.
- The notification policy table is private and readable only by the trusted service role. Policy editing is not exposed to staff/customer clients.

## Verification

Run tests/sql/090_support_sla_staff_breach_notifications_smoke.sql after applying the complete migration chain. The Deno regression test checks the migration's security, recipient and idempotency contract.
