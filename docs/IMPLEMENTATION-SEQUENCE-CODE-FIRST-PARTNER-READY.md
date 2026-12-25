# Rewario implementation sequence — code-first, integration-ready

**Decision:** Complete the customer-facing, administration, staff, supplier, merchant, corporate and fulfilment application folders and files before expanding the database migration programme or activating external integrations.

**Purpose:** Produce a coherent, demonstrable Rewario platform that can be presented to prospective payment, VTU, bill-payment, messaging, logistics and other partners. The platform must demonstrate real product journeys and operational controls without pretending that unapproved providers are live.

## 1. Current development mode

- Primary focus: complete the application code, page structure, responsive interfaces, shared components, client-side state and validation, role-aware navigation, portal journeys, API contracts, adapter interfaces, configuration placeholders, documentation and automated code checks.
- Keep existing database migrations and schema work stable. Do not add new schema migrations merely to support the next UI page. Record any required future schema changes in a migration backlog and implement them in the later integration/data phase.
- Existing local CI checks may continue to run to protect the current baseline. Fix regressions that block code quality, but do not interpret that as permission to continue expanding database scope.
- No live provider credentials, production API calls, payment collection, airtime/data fulfilment, bill payment, SMS/WhatsApp delivery, courier booking or other real external transactions until the relevant partner approval and explicit production authorisation.
- No production Supabase migration, Edge Function deployment, PR merge or production deployment without the appropriate separate approval.

## 2. Provider integration placeholders

Every external provider integration must have a clear, documented contract and a safe non-live adapter. The platform must not contain fake provider success responses that could be mistaken for real fulfilment.

For each integration, provide:
- provider-neutral interface and typed request/response models;
- configuration keys and environment-variable examples containing placeholders only;
- capability and status flags (not configured, sandbox-ready, awaiting approval, enabled, paused, retired);
- a disabled-by-default adapter that returns a clear unavailable/not-configured result;
- webhook/callback route contract, signature-verification boundary and idempotency expectations;
- timeout, retry, reconciliation, reversal/refund and unknown-status behaviour where relevant;
- admin-visible connection status and safe test/demo mode;
- documentation listing the partner information and credentials required later.

Never put real secrets in source code, browser bundles, example files or public repository content. Do not store card PAN, CVV or payment PIN. Do not show a simulated payment or fulfilment as completed.

## 3. Code-first completion order

### A. Shared application foundation
- Finish routing, layouts, design tokens, responsive rules, navigation, accessible components, form patterns, validation, loading/empty/error/success states, notification surfaces and reusable status/timeline components.
- Complete public website, SEO-safe public pages, PWA shell, manifest, offline behaviour and private-page noindex rules.
- Complete shared authentication/session handling, profile, preferences, consent, security settings, support entry points and role-aware access-denied states.

### B. Customer application
- Complete customer dashboard, profile, contact management and account settings.
- Complete standalone airtime and data journeys, including network, number, bundle/amount, review, demo-mode checkout, pending/disabled provider states, receipts, transaction history and support.
- Complete approved bill/value-service catalogue and journeys with unavailable-provider states.
- Complete Rewario Gifts sender journey, envelope/card design selection, message studio, recipient invitation/reveal PIN flow, separate redemption-secret journey, split redemption interface, guest redemption and gift history.
- Complete Rewario Surprises card-only journey, physical-card designer, size/finish options, quote/preview/approval screens, address and delivery preferences, order tracking and support. Product-plus-card remains clearly gated until procurement and fulfilment are ready.
- Complete rewards/points views without conflating points, gift value or ordinary payments.
- Complete customer support, notifications, saved recipients, receipts and transaction/order histories.

### C. Corporate gifting application
- Complete organisation onboarding/profile, roles, member invitations, brand assets, card templates, campaign creation, single and bulk gifting, recipient import/validation, budgets, spend limits, approvals, cost centres, status reporting and audit views.
- Corporate roles remain separate from Rewario Super Admin privileges.

### D. Merchant and supplier portals
- Complete merchant onboarding, evidence/status views, agreements, team roles, store profile, locations, catalogue/listing submissions, availability, redemption/verification and support.
- Complete supplier onboarding, evidence/status, agreements, memberships, product offers, quotation responses, catalogue submissions, procurement communication and supplier support.
- Supplier/merchant private commercial data must never leak into customer-facing catalogue responses.

### E. Admin and operations application
- Complete super-admin dashboard, service controls, staff and scoped role management, customer management, Gifts, Surprises, VTU, payment, support, notifications, marketplace, merchants, suppliers, corporate accounts, procurement, delivery, reports, audit and configuration workspaces.
- Complete operational queues and exception handling: pending, failed, disputed, unknown, cancelled, refunded and escalated records.
- Enforce maker-checker and least-privilege controls in UI contracts and server authorization boundaries.

### F. Procurement, fulfilment and logistics portals
- Complete procurement review, quotation comparison, approval, purchase order, supplier acknowledgement, goods receiving, inspection/discrepancy, stock control and audit screens.
- Complete fulfilment workbench, card production/packaging, parcel identity, dispatch, courier-company portal, rider handover, QR/barcode checkpoints, recipient delivery confirmation, failed delivery and returns.
- Use manual/demo workflow mode until authorised logistics integrations are connected.

### G. Shared communication and AI experiences
- Complete AI Message Studio across Gifts, Surprises and Corporate gifting, including editable generated text and user-written messages.
- Complete voice/video recording capture and consent UX, notification preferences and delivery status.
- Design voice-call escalation as a controlled future integration with consent, quiet hours, attempt limits and opt-out.

## 4. Demonstration readiness

Before partner presentations, provide:
- coherent, navigable journeys across all major portals;
- clearly labelled demonstration data and demo-mode transactions;
- realistic empty, pending, unavailable and failed states;
- a partner integration directory explaining each connection point and required credentials/approvals;
- architecture and security overview;
- screenshots or a guided demo script for payment, VTU, bill-payment, communications and logistics partners;
- no claims of live approvals, live transactions or provider partnerships that do not exist.

Demo data must be isolated from production and clearly identified. Never use real customer information in demos.

## 5. Later integration and migration phase

Only after the application folders and code paths are substantially complete:
1. Review the code against the feature register and produce a consolidated data/API contract.
2. Reconcile existing schema and migrations against the completed application; identify gaps rather than blindly adding tables.
3. Implement and test the required migrations in a clean local environment.
4. Connect sandbox credentials and provider test environments when available.
5. Complete webhook, reconciliation, failure/retry and end-to-end integration tests.
6. Obtain partner approvals and production credentials.
7. Conduct a separately authorised production migration and staged launch.

## 6. Definition of code-complete

A portal or feature is not complete merely because its HTML page exists. It must have:
- all agreed screens and navigation;
- working forms, validation and client-side interactions;
- loading, empty, error, disabled and success states;
- role-appropriate access and privacy boundaries;
- responsive mobile and desktop layouts;
- typed API contracts and safe disabled adapters for external dependencies;
- accessibility and basic browser/syntax tests;
- documented future backend/schema requirements.

A feature may be labelled **UI-complete / integration-pending** only when the above application work is complete and its external dependency is honestly disclosed.

## 7. Immediate next work

Pause new supplier quotation/procurement migrations. The customer surface now includes digital Gifts, recipient reveal/redemption, marketplace, airtime/data, bill-payment preview, physical Surprises, shared AI Message Studio, local-only voice/video capture, profile, support, notifications, Rewario Credit and Rewards, plus future travel/mobility partner pages. Continue closing the remaining customer gaps and validating each route before starting the corporate gifting portal. Then proceed through merchant/supplier self-service, admin/operations, procurement and logistics portals. Keep the master feature register and file-by-file completion evidence current so placeholders cannot be mistaken for finished work.
