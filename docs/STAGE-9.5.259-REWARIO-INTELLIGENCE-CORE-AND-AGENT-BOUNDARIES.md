# Stage 9.5.259 — Rewario Intelligence Core and Role-Scoped Agents

## Purpose

Establish one shared policy foundation for Rewario's customer, service, partner and administration assistance. Rewario Intelligence is not a single unrestricted chatbot. It is a central task router with domain-specific assistants, a bounded workflow layer and the existing Rewario APIs as the only route to protected records or mutations.

This stage adds the task registry and authorization boundary only. It does not claim that every agent or automation is already connected or active.

## Repository audit — current foundations

The repository already contains substantial non-AI business capabilities that the Intelligence layer can eventually assist:

- **Customer:** Digital Gifts, Rewario Surprises, Card Studio, Message Studio, Concierge, value services, account records, notifications, customer support case intake/history/replies and a searchable Help Centre.
- **Service operations:** support queues, case assignment and staff actions, internal notes, escalation rules, SLA clocks and reporting, merchant/supplier onboarding and verification, agreements, listings, procurement acknowledgements/orders, delivery, pricing and reconciliation workflows.
- **Administration:** scoped roles and permissions, regional administration, operational dashboards/reports, merchant and supplier governance, support operations, payment/provider configuration and a Super Admin Security Command Centre with audited event review.
- **Audit/security:** append-only audit foundations, sensitive-field redaction, role/scope checks, security telemetry and dedicated admin endpoints.

These are existing application workflows, not evidence that AI currently operates them.

## Current AI/automation status

- The Concierge is deterministic, advisory logic for Digital Gifts and Surprises. It does not create orders, select redemption items, charge customers or invent stock, prices or delivery availability.
- Message Studio has deterministic composition and limited phrase-level refinement; an optional external writing provider is separate.
- Card Studio parses supported instructions and composes original SVG/vector artwork. It is not unrestricted image generation.
- The new shared Intelligence Core registry defines task boundaries, but is not yet wired into the Concierge, support, merchant, supplier or admin endpoints.
- Existing support SLA scheduling has a signed receiver and atomic monitor contract, but the documented scheduler activation requires secured secrets and deliberate operational setup. Do not treat it as a live autonomous workflow by default.

## Agent map and responsibilities

| Agent | Intended users | Initial responsibilities |
|---|---|---|
| Customer Concierge | Customers and recipients | Gift guidance, service explanations, recipient-safe help, support-case preparation |
| Gift & Creative | Customers | Message drafts, card design briefs, gift journey explanations |
| Customer Support | Support staff | Case summaries, reply drafts, categorisation and routing recommendations |
| Merchant Operations | Merchants and authorised staff | Onboarding guidance, listing feedback, evidence completeness and exception summaries |
| Supplier Operations | Suppliers and authorised staff | Onboarding guidance, procurement status explanations and exception summaries |
| Admin Operations | Scoped administrators | Operational summaries, SLA/backlog warnings, workflow recommendations |
| Security Review | Super Admin / specifically authorised security reviewers | Security-event prioritisation and investigation summaries; no autonomous closure or suppression |

Each agent must use the same central policy registry, verified actor identity, live permissions, geographic scope, data minimisation and audit requirements.

## Autonomy levels

1. **Read-only:** retrieve only records the caller is already entitled to see.
2. **Advisory:** explain or recommend without changing platform state.
3. **Draft-only:** prepare text or a proposed response; a human reviews and submits it.
4. **Recommendation-only:** identify an exception and propose a next step; no mutation.
5. **Approval-required:** prepare a routine action for explicit authorised confirmation, then delegate execution to the existing domain API.

No agent may directly execute a database mutation, payment, refund, wallet/credit change, redemption, order approval, fulfilment release, merchant/supplier approval, role/permission change, payment-provider configuration change or security-alert closure. Those remain in the existing permission-checked and audited workflows, including maker-checker controls where required.

## Zero-paid-AI operating model

The first release should remain useful without a paid AI subscription:
- deterministic task routing and business rules;
- bounded natural-language phrase/intent recognition;
- approved catalogue and policy data retrieved from existing APIs;
- reusable templates and draft composition;
- scheduled/event-driven checks only after their server-side activation gates are satisfied.

A separately configured writing/reasoning provider may improve open-ended language later, but it must be optional, server-side, budget-controlled and unable to bypass the same policies. No customer-facing copy should expose internal implementation or provider-cost details.

## Delivery sequence

1. **Core policy foundation (this stage):** task registry, actor allowlists, verification/scope preconditions, autonomy and execution boundaries.
2. **Customer agent integration:** connect gift/service status reads and support-case preparation through customer-owned APIs; retain Concierge's Digital Gift/Surprises separation.
3. **Support agent:** authorised assigned-case summaries, reply drafts, suggested categories/priorities and team routing; staff must submit replies/actions.
4. **Merchant and supplier agents:** own-record guidance, submission completeness and procurement status; governance decisions remain with authorised reviewers.
5. **Admin Intelligence:** permission-scoped aggregate reports, SLA/backlog/security triage and recommendation-only operational insights.
6. **Controlled workflow assistance:** action preview, confirmation, existing endpoint execution, maker-checker where applicable, idempotency and audit.
7. **Automation engine:** explicit event registry, bounded schedules, retries, dead-letter/exception handling, run ledger, monitoring and kill switches. Activate each automation only after operational readiness and secret configuration are verified.

## Acceptance and release boundary

- Cross-role task requests fail closed.
- Every task declares its domain, permitted actor types, data-access scope, autonomy and execution boundary.
- No task can directly execute privileged actions.
- The registry is covered by shared CI regression tests.
- This stage adds no database migration, provider secret, cron activation, production Edge Function deployment or production data change.
- A task being registered does not mean its agent is integrated or live; each integration requires its own implementation and tests.
