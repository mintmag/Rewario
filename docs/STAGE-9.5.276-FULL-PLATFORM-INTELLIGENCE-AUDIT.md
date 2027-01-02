# Stage 9.5.276 — Full-Platform Rewario Intelligence Audit and Integration Blueprint

## Status and scope

This is a repository-level architecture audit of the feature branch `feature/zero-cost-ai-card-studio` at commit `18824b7fcaf8986163ed7ee2c06ab6bbd864a6b3` (30 December 2026). It records code and workflow evidence visible in that branch. It is not a claim that every feature is live in production, connected to provider credentials, deployed, or enabled.

Repository inventory at the audited commit:
- 1,120 tracked files in the recursive Git tree.
- 269 files under `supabase/functions/` (shared modules, endpoints and tests included).
- 124 SQL migration files under `supabase/migrations/`.
- 67 files under `admin/`.
- 22 GitHub Actions workflow files.

The current branch is a feature branch associated with open draft PR #46. Production must remain unchanged until the user explicitly authorises the relevant release steps.

## 1. Executive finding

Rewario is a broad gifting and value-services platform with existing domain workflows. It is not an empty application waiting for an AI chatbot.

The repository already has:
- Digital Rewario Gifts and a separate physical Rewario Surprises service.
- Gift creation, payment initiation/verification, recipient reveal, redemption options, redemption orders and fulfilment-related controls.
- Airtime/data/value-service endpoints and VTU reconciliation.
- Marketplace catalogue, merchant and supplier onboarding/governance, partner services and procurement workflows.
- Physical card catalogues, proofing, production approval, artifact integrity and delivery operations.
- Customer profiles, support tickets, staff queues, assignment, escalation and SLA functions.
- Email, WhatsApp and SMS notification/provider foundations.
- A Super Admin Security Command Centre, role/permission controls, audit events and regional administration.
- Customer Concierge, Message Studio, Card Studio, staff Support Intelligence and a shared Intelligence task-policy registry.

The central gap is not a lack of business features. It is the absence of a complete, shared orchestration layer that understands these existing domain services and safely coordinates assistance and automation across them.

## 2. Existing intelligence components — actual maturity

| Component | Existing implementation evidence | Audited maturity |
|---|---|---|
| Intelligence Core | `supabase/functions/_shared/intelligence-core.ts` and tests define task keys, actors, domains, autonomy, data-access classes and execution boundaries. | Policy registry, not a complete runtime/orchestrator. |
| Customer Concierge | `rewario-concierge`, `_shared/concierge.ts`, customer UI/service. Authenticated, rate-limited, catalogue-aware advisory guidance for Digital Gifts and Surprises. | Integrated for bounded advice; no transaction execution. |
| Message Studio | `_shared/message-studio.ts`, `js/message-studio.js`, tests and gift journey integration. | Deterministic message composition/refinement; not unrestricted generative AI. |
| Card Studio | `instruction-parser.ts`, `svg-composer.ts`, app/UI and regression tests. | In-house prompt-to-vector design for supported instructions; not unrestricted image generation. |
| Support Intelligence | `support-intelligence` endpoint and helper. Checks staff permissions and active assignment/global scope, excludes internal notes from customer-facing summaries, drafts replies and recommendations. | Integrated staff-only assistance; draft/recommendation only. |
| Email communications | Resend inbound webhook, thread persistence, attachment quarantine and staff-approved email replies. | Inbound/outbound communications foundations exist; Intelligence policy does not make this an autonomous email agent. |
| WhatsApp communications | Meta inbound webhook, conversation persistence, staff routing, verified-phone matching, preference governance and approved-template replies. | Inbound/outbound communications foundations exist; human approval and consent gates remain. |
| SMS communications | Termii outbound adapter and recipient notification worker; delivery-status callback support; SMS STOP/START classifier foundation. | Outbound transactional SMS exists. No inbound Termii customer-message webhook was found in the audited tree. |
| Merchant Intelligence | Merchant portal, onboarding, evidence, agreements, listing and governance endpoints exist; task policies describe guidance/feedback. | Domain APIs exist; no integrated merchant-facing intelligence agent was found. |
| Supplier Intelligence | Supplier portal, onboarding, verification, procurement and agreement endpoints exist; task policies describe guidance/status. | Domain APIs exist; no integrated supplier-facing intelligence agent was found. |
| Admin Operations Intelligence | Admin dashboards, regional scope, support SLA, governance and payment/provider endpoints exist; task policies describe summaries/recommendations. | Admin domain APIs exist; no shared admin intelligence orchestrator was found. |
| Security Intelligence | Security Command Centre and security event/audit foundations exist; a security triage task is registered. | Security operations exist; AI-assisted event triage is not yet a complete integrated agent. |
| Automation runtime | Some individual scheduled/triggered workflows and SLA monitor foundations exist. | No single cross-domain event registry, automation run ledger, retry/dead-letter framework and governed workflow coordinator was found as a complete Rewario-wide runtime. |

A task's presence in `REWARIO_INTELLIGENCE_TASKS` is a policy declaration, not proof that a UI, endpoint, event subscription, schedule or agent is operational.

## 3. Platform capability map for intelligence integration

The following is the integration map. Existing domain endpoints remain authoritative; intelligence must call them through authenticated, permission-checked service boundaries.

### A. Customer and recipient experience
Existing domains include authentication/profile, customer dashboard and gift history, Digital Gifts, Surprises, reveal, redemption, notification inbox, communication preferences, support intake/history, value services and rewards.

Intelligence responsibilities:
- Explain the correct service and guide users through the right journey.
- Retrieve only the authenticated customer's own status and permitted catalogue data.
- Explain payment, gift, reveal, redemption, order and delivery states using server-confirmed facts.
- Help prepare support requests and route users to the correct existing workflow.
- Never reveal a PIN, redemption secret, private recipient media, another user's records or internal staff notes.

### B. Digital Rewario Gifts
Existing domains include gift draft creation, payment creation/verification, provider webhooks, notification delivery, reveal sessions, redemption options/orders, atomic reservations and gift lifecycle history.

Intelligence responsibilities:
- Explain the value-first model and preserve recipient choice.
- Help with message/card/envelope composition and required checkout information.
- Explain only verified gift/payment/reveal/redemption status.
- Detect incomplete or inconsistent journey states and recommend the correct recovery route.
- Never create value, change balances, initiate refunds, authorise redemption or claim payment success itself.

### C. Rewario Surprises and physical fulfilment
Existing domains include card-only order intake, pricing calculation foundations, card catalogues, print options, proof review, production approval, artifact integrity, delivery operations and order queues.

Intelligence responsibilities:
- Guide the distinct physical-gift journey.
- Use actual customer-selectable catalogue/print/packaging and trusted quote data.
- Explain confirmed delivery and production milestones.
- Summarise fulfilment exceptions for authorised staff.
- Never invent availability, prices, delivery ETAs or supplier commitments; never approve print, release fulfilment or mark delivery complete.

### D. Marketplace, merchants, partners and suppliers
Existing domains include marketplace catalogue/store listings, merchant onboarding/governance/memberships/agreements, partner-service availability, supplier onboarding/governance/agreements, procurement orders and acknowledgements.

Intelligence responsibilities:
- Customer-side: explain published, eligible offers and destination coverage using catalogue APIs.
- Merchant-side: explain own onboarding/evidence/listing requirements and submission status.
- Supplier-side: explain own verification/procurement status.
- Staff-side: prepare evidence-completeness and exception summaries.
- Governance decisions, catalogue publication, procurement commitments and supplier/merchant approvals remain in existing authorised workflows.

### E. Value services, payments and reconciliation
Existing domains include payment provider configuration, Paystack/Flutterwave callbacks and verification, VTU purchase/history/requery/reconciliation, customer wallet/rewards views and provider routing.

Intelligence responsibilities:
- Explain the customer's own transaction and service status.
- Identify stale, ambiguous or failed provider states and recommend the existing requery/reconciliation process.
- Surface aggregate exceptions to authorised finance/admin roles.
- Never expose provider secrets, execute financial writes, alter balances, fabricate settlement or silently switch payment providers.

### F. Communications and customer support
Existing domains include notification adapters, recipient delivery workers, email/WhatsApp inbox webhooks, conversation routing, identity matching, attachments, replies, channel preferences, consent ledger and delivery enforcement.

Intelligence responsibilities:
- Classify inbound messages, prepare summaries and draft responses within assigned case scope.
- Apply channel- and purpose-specific consent and provider rules.
- Keep essential transactional notifications separate from optional support/marketing preferences.
- Require staff approval for support replies and use the existing provider send endpoints.
- Keep inbound SMS integration separate from existing outbound SMS and delivery-status callbacks.

### G. Administration, regional operations and security
Existing domains include scoped roles/permissions, regional settings, service launch controls, admin overview, pricing, support SLA, governance queues, delivery, payment-provider administration and the Security Command Centre.

Intelligence responsibilities:
- Produce permission-scoped operational summaries and exception prioritisation.
- Respect country/state/city/team scope and the authenticated administrator's live permissions.
- Identify suspicious access/payment/admin activity and prepare investigation summaries.
- Recommend operational actions, with explicit approval and existing maker-checker controls where applicable.
- Never grant permissions, change provider configuration, close security alerts or approve high-risk actions autonomously.

## 4. Architectural target

Rewario should have one shared Intelligence Runtime with specialised domain agents. It must not become a second source of truth or a parallel business backend.

### Layer 1 — Actor and policy gateway
- Derive identity from verified Supabase Auth/session or verified provider identity.
- Resolve current role, permissions, team assignment and geographic scope from trusted server-side sources.
- Resolve the task against the shared task registry.
- Reject unknown tasks, unsupported actors, missing verification and unverified scope.
- Apply rate limits, request bounds, data minimisation and safe response rules.

### Layer 2 — Intent and task router
- Parse supported natural-language requests into a finite, testable task taxonomy.
- Ask for clarification only when a required parameter is missing.
- Keep confidence/ambiguity explicit; unknown requests must fall back safely rather than trigger a guessed action.
- Route each task to one existing domain agent/service contract.
- Separate customer guidance, status lookup, staff drafting, admin recommendation and approval-required actions.

### Layer 3 — Domain adapters
- Customer/Gift adapter.
- Surprises/Fulfilment adapter.
- Value Services/Payment adapter.
- Marketplace/Merchant/Partner adapter.
- Supplier/Procurement adapter.
- Support/Communications adapter.
- Administration/Regional Operations adapter.
- Security/Audit adapter.

Each adapter must call the existing domain endpoint or a narrowly scoped server-side service. No adapter may query arbitrary tables or bypass existing domain invariants merely because it runs inside an AI function.

### Layer 4 — Workflow and automation runtime
- Versioned event registry with explicit producer, event schema, allowed consumer and data classification.
- Trigger policy and activation state for each automation.
- Idempotent automation-run ledger with correlation IDs.
- Bounded retries, backoff, terminal failure and dead-letter/exception handling.
- Kill switch per automation and global kill switch.
- Run status, duration, outcome, redacted diagnostic metadata and immutable audit linkage.
- Human approval queue for actions requiring confirmation.
- Scheduler activation only after secrets, ownership, operational monitoring and recovery have been verified.

### Layer 5 — Experience surfaces
- Customer Concierge across relevant customer journeys.
- Recipient-safe help during reveal/redemption and delivery.
- Staff Support Desk intelligence.
- Merchant and supplier portal assistance.
- Scoped Admin Operations Intelligence.
- Super Admin security and platform oversight.

These are role-specific surfaces over the same policy/runtime, not separate ungoverned agents.

## 5. Autonomy and approval boundaries

| Level | Permitted behaviour |
|---|---|
| Read-only | Read only records already visible to the authenticated actor. |
| Advisory | Explain, guide and recommend without state mutation. |
| Draft-only | Prepare editable messages, notes or action proposals. |
| Recommendation-only | Detect and prioritise exceptions; human chooses next action. |
| Approval-required | Present an exact action preview; require explicit authorised approval; execute only by delegating to the existing domain API. |

The following must remain outside autonomous execution: payment settlement, refunds, wallet/credit/points balance changes, gift activation/reveal secrets, redemption authorisation, order/print/fulfilment approvals, delivery completion, merchant/supplier approval, role/permission changes, payment-provider configuration and security-alert closure.

Approval must be bound to the exact action payload, actor, target record, expiry and idempotency key. A changed payload requires a new approval.

## 6. Zero-paid-AI operating strategy

The first operational release must work without a paid AI subscription:
- Deterministic intent classification and task routing for supported requests.
- Existing catalogue and domain data as the factual source.
- Templates and bounded natural-language composition.
- Existing Card Studio SVG composition and Message Studio refinements.
- Rules-based monitoring and event-driven workflows.
- Optional external language/reasoning providers remain separate, server-side, budget-controlled and incapable of bypassing the same policy gateway.

The product must not claim unrestricted generative capability where only deterministic or template-based assistance exists. Customer-facing language must not expose internal implementation details.

## 7. Prioritised implementation sequence

1. **Complete the platform capability contract:** maintain a machine-readable map of domain agents, existing service adapters, actor scope, task policy, maturity and activation requirements.
2. **Build the shared runtime/router:** verified actor context, bounded intent routing, task execution interface, structured result envelope, trace/correlation IDs and audit integration.
3. **Connect customer read-only intelligence:** own gift lifecycle, payment state, redemption/order status, delivery state and value-service transaction status through existing APIs.
4. **Connect the customer journey assistant:** hand off safely among Concierge, Message Studio, Card Studio, Digital Gifts, Surprises, Help Centre and customer support without duplicating checkout or transaction logic.
5. **Connect support and communications intelligence:** inbox classification, case/thread summaries, draft replies and escalation recommendations, with consent checks and explicit human send approval.
6. **Build merchant and supplier assistants:** own-record guidance, onboarding/evidence completeness, listing/procurement status and exception summaries.
7. **Build scoped Admin Operations Intelligence:** operational aggregates, SLA/backlog, fulfilment, marketplace, reconciliation and regional exception summaries.
8. **Build Security Intelligence:** prioritise security events and produce investigation briefs for authorised reviewers, without auto-closing alerts.
9. **Add event-driven automation runtime:** event registry, run ledger, idempotency, retries, dead-letter handling, approvals, kill switches and operational observability.
10. **Run end-to-end integration and security validation:** actor/scope matrix, data-leak tests, prompt-injection/untrusted-input tests, idempotency/replay tests, workflow failure recovery and regression across existing product journeys.

Stages 2–10 should be delivered in small reviewable commits with dedicated tests. Do not implement every domain agent in one oversized change.

## 8. Immediate implementation priority

The next code stage after this audit should be the shared Intelligence Runtime foundation, not another isolated communications feature. Its first deliverable should be a deterministic, fail-closed task router that consumes the existing task registry and returns typed task decisions without directly mutating business data. It should expose an adapter contract so each later domain integration can connect through its owning API.

The first customer-facing integration after the runtime should be read-only status explanation for the authenticated customer's own records, because this connects the intelligence layer to Rewario's real operating data while keeping financial and fulfilment authority in existing backend services.

## 9. Release and validation boundaries

- This audit changes documentation only.
- No database migration, production data change, Edge Function deployment, provider activation, provider secret configuration, scheduler activation or production deployment is authorised by this stage.
- Branch CI and preview deployment are validation evidence only; they do not make the feature branch production.
- Keep PR #46 open and draft unless the user separately requests review/merge.
- Re-check all claims against the exact commit under test. Never substitute a previous commit's test result for the current head.
