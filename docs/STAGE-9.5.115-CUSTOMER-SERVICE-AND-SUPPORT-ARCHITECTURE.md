# Stage 9.5.115 — Customer service and support architecture

## Decision

Customer service is a core Rewario platform capability, not an optional post-launch addition. It must serve every customer-facing product and operational domain.

## Scope

### Customer experience
- Public searchable help centre with maintained FAQs and troubleshooting.
- Authenticated support case creation, case reference, case history and customer-visible replies/status.
- Transaction-linked complaint entry for airtime, data, bills, payment, Gifts, Surprises, redemption, marketplace and delivery.
- Approved evidence attachments with strict file type, size, malware and private-access controls.
- Clear channel choices: in-platform messaging and configured WhatsApp, email and telephone contact details.
- Privacy-safe notifications for receipt, status, information requests, escalation and resolution.

### Staff operations
- Separate staff support workspace with queue, assignment, priority, category, ownership, SLA clocks, overdue alerts and escalation.
- Customer-visible replies separated from internal-only notes.
- Specialist queues for payments, provider/VTU, Gifts, Surprises/delivery, marketplace and corporate cases.
- Supervisor review and controlled case reopen/close.
- Append-only case event history and audit trail.

### Permissions and financial controls
- Frontline support can investigate and communicate but cannot automatically issue refunds, reverse payments, manually fulfil value, change balances or grant permissions.
- Refunds, reversals, manual fulfilment and sensitive account actions require dedicated permissions, server-side validation, reason capture and maker-checker approval where appropriate.
- Regional support contacts and regional case queues are scoped by country/state/city. Regional administrators cannot gain global or Super Admin access.
- Customer, transaction, attachment and organisation records are visible only where the assigned role and case relationship authorise access.

### Security and privacy
- Never collect/store card number, CVV, password, OTP, gift reveal PIN or redemption secret in a ticket.
- Resolve transaction ownership server-side; ignore client-supplied actor IDs.
- Rate-limit case creation/replies and protect against spam, duplicate floods and abusive uploads.
- Keep attachments private; validate content and size, scan for malware where supported, and issue short-lived access only to authorised viewers.
- Keep internal notes and staff-only metadata out of customer responses, exports and notifications.
- Audit reads of sensitive case data and all staff mutations.

### Case lifecycle and measurement
Suggested controlled lifecycle:
`new → triaged → assigned → awaiting_customer / awaiting_provider → escalated → resolved → closed`

Transitions are role- and state-validated; not every transition is valid from every state. Track first response, resolution, backlog, SLA breaches, reopen rate and provider incident trends without exposing unnecessary personal data.

## Current repository audit

- The repository contains only `customer/support/.gitkeep`; there is no customer support page or working ticketing UI yet.
- `supabase/functions/regional-support/index.ts` is a one-byte placeholder, not a working regional support API.
- The database already contains the Stage 9.8.18 regional support and ticketing schema (`support_tickets`, assignments, messages, events, escalation rules and regional contacts/hours). The gap is not a missing base schema: the inspected branch has no working customer support Edge Function or customer/staff support UI. The existing `regional-support` Edge Function is a one-byte placeholder.
- This stage therefore records the complete support architecture and release requirements; it does not claim that customer ticketing, staff case management, regional support CRUD or live WhatsApp/email/telephone channels are implemented.
- The platform's notification infrastructure and existing customer notification inbox may be reused only after their access controls and event contracts are verified.

## Delivery sequence

1. Reuse and audit the Stage 9.8.18 ticket, message, event, assignment and regional tables; preserve their existing RLS and role permission model.
2. Add an atomic case-intake database operation and authenticated customer API, with server-derived identity and transaction-link validation.
3. Implement customer case history/replies, then staff queues, assignment, internal notes, escalation, SLA and audit.
4. Implement staff queues, assignment, internal notes, escalation, SLA and audit.
5. Implement configurable regional support channels and help-centre content management.
6. Integrate approved external channels one at a time, with provider credentials stored only as server-side secrets.
7. Test customer isolation, staff scope, internal-note privacy, attachment access, lifecycle, audit, rate limits and incident handling.
8. Activate live channels only after support staffing, contact ownership, service hours and operational readiness are confirmed.

## Release boundary

No live support phone number, WhatsApp endpoint, email sender, support provider, production secret or customer contact workflow is activated by this architecture stage. Stage 9.5.116 adds a new local migration for atomic intake; it is not applied to any production database. No production Supabase project or deployment is modified.
