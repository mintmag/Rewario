# Rewario code-first completion audit — 23 December 2026

## Repository snapshot

- Repository: `mintmag/Rewario`
- Development branch: `feature/rewario-architecture-continuation`
- Snapshot commit before this audit: `03b4be90121a89155905f63067f4c5abdc485395`
- Tracked files: 832
- Supabase migrations: 93
- Edge Function entry points: 86
- Test files: 97
- Documentation files: 187

This is a current tree inventory, not a claim that all 832 files are functionally complete.

## Governing development order

`IMPLEMENTATION-SEQUENCE-CODE-FIRST-PARTNER-READY.md` remains authoritative. Complete working application journeys before expanding the database migration programme. Keep existing migrations stable unless a verified blocker requires a later, consolidated data-contract change.

## Empty-file audit

The current tree previously had seven one-byte Edge Function entry points. They have now been replaced with explicit, typed, fail-closed contracts:

- `admin-actions`: legacy catch-all route returns a retired-route response; privileged operations must use narrow, permission-checked endpoints.
- `gift-circle`: remains deferred; no contribution or payout operation is accepted.
- `gift-this`: unavailable until product restrictions, quote, inventory reservation and redemption are implemented.
- `partner-webhooks`: unavailable until provider-specific signature verification, replay protection, event idempotency and reconciliation are implemented.
- `process-delivery`: unavailable until dispatch, parcel identity and immutable custody checkpoint processing are implemented.
- `process-notification-response`: unavailable until trusted inbound channel events and replay protection are implemented.
- `send-voice-call`: unavailable until recipient consent, quiet-hour controls, attempt limits and an approved voice provider are configured.

A shared unavailable-endpoint helper standardises the HTTP 503 response. These routes do not simulate successful actions and remain JWT-protected. The former broad admin action router is not restored.

One one-byte file remains: `sitemap`. It must not be populated with a guessed public hostname. Generate a standards-compliant sitemap only after the canonical production domain and public route list are confirmed.

## Application surfaces that still require completion

### Customer application
- Validate all customer navigation and each form against the actual Edge Function contract, not just page markup.
- Complete standalone airtime/data purchase review, trusted pricing, payment hand-off, pending/unknown/failure/reversal states, receipt and support linking. The customer UI and VTU backend foundations exist, but provider fulfilment remains disabled until approval.
- Complete electricity, television, internet and other approved bill categories with product catalogue, quote and transaction states; the current bill preview must not imply payment or fulfilment.
- Complete Rewario Gifts sender envelope/card independent selection, message/media attachment, quote, payment gate, scheduling, recipient delivery and status reconciliation.
- Complete Rewario Surprises physical-card design preview, front/back/inside print proof, paper/finish/size selection, trusted quote, payment gate, production/packaging/dispatch and recipient tracking. The existing customer card-only draft journey is not the full paid fulfilment lifecycle.
- Finish customer marketplace cart/quote/order/payment and transaction-safe merchant fulfilment; current browse/detail/store discovery surfaces are foundations.
- Finish account, notification, rewards, wallet/credit, history, support, travel and mobility surfaces against their current contracts and honestly disabled providers.

### Corporate gifting
- Complete organisation onboarding, brand assets, approved sender identity, roles/invitations, templates, campaign draft/review/approval, recipient import, budgets, single/bulk gift funding, reporting and audit.
- Keep corporate membership and spending authority separate from Rewario Super Admin permissions.

### Merchant and supplier portals
- Complete supplier offer/pricing submissions, quote responses, product catalogue imports, inventory/feed review and procurement communication.
- Complete merchant redemption/fulfilment confirmations, availability maintenance, store operations, dispute/support and settlement visibility.
- Keep retail merchants and private procurement suppliers distinct. Never expose supplier identity, internal costs or private commercial records to gift recipients.

### Administration and operations
- Implement real permission-gated workspaces for staff/role delegation, service controls, regional settings, pricing, support, payment reconciliation, VTU reconciliation, marketplace, merchants, suppliers, corporate accounts, partner connections, procurement, fulfilment, reports and audit.
- Existing pages such as support, regional settings, pricing, marketplace, merchant/supplier governance, physical cards and delivery queue must be audited for complete read/write operations and server-side permission checks.
- Directory markers under `admin/reports`, `admin/settings`, `admin/staff`, `admin/surprises` and `admin/partner-services` are not screens or completed modules.

### Procurement and fulfilment
- Complete purchase-order approval, supplier acknowledgement, receiving/inspection, discrepancy handling, stock allocation, card print production, quality control, packaging, parcel identity, courier handover, QR/barcode custody events, delivery proof, failed delivery, returns and customer aftercare.
- Manual operations mode must be explicit and auditable until an approved logistics provider is connected.

## External dependencies that remain disabled

Payment gateways, VTU/bill providers, AI generation, SMS, WhatsApp, email, voice calls, courier, mobility and travel providers must use provider-neutral interfaces and safe disabled adapters until approvals and credentials are configured. No source file may contain a production secret. No provider adapter may claim success without a verified provider result.

## Verification

- New Deno regression test: `tests/architecture/deferred-entrypoints-regression.test.ts`.
- Shared CI type-checks the seven formerly empty Edge Function routes and the shared fail-closed helper.
- Shared CI runs the regression test.
- Full clean local Supabase bootstrap for the existing 93-migration chain passed at commit `03b4be90121a89155905f63067f4c5abdc485395`.
- The new code-only changes do not add migrations and do not change the hosted Supabase project.

## Release boundary

All work remains on the development branch and PR #15. No PR merge, production deployment, hosted database migration, payment collection, provider activation, production secret configuration or scheduled worker activation is included.
