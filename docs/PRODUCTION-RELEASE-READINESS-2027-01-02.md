# Rewario Production Release Readiness — 2 January 2027

## Purpose and scope

This is a point-in-time comparison of the connected Rewario Supabase project `ooofhmczghtfziwefhpq` against the working branch `fix/customer-mobile-journey-ui` at commit `7a436bdc3920e8d4634d6dda6e21ea0cb1815cfa`. It is an operational release inventory, not a claim that the branch is production-ready.

No production migrations, Edge Function deployments, secret changes, PR merge or production Vercel deployment were performed during this audit.

## Connected Supabase project

- Project name: Rewario
- Project ref: `ooofhmczghtfziwefhpq`
- Project status: `ACTIVE_HEALTHY`
- PostgreSQL: 17.12
- Applied migration records: 115
- Repository migration files: 141 (including `.gitkeep`)
- Repository migration files not yet recorded as applied: 25

## Missing migrations

These migration files exist in the working branch but were not present in the connected project's migration history at audit time. They must be reviewed and applied in repository order only after the full release rehearsal, backup/restore plan and dependency checks.

1. `20261228230000_unified_communications_inbox.sql`
2. `20261229010000_communications_conversation_assignment.sql`
3. `20261229020000_verified_communications_customer_matching.sql`
4. `20261229030000_resend_inbound_email_threads.sql`
5. `20261229040000_communications_reply_and_attachment_quarantine.sql`
6. `20261229050000_communications_whatsapp_outbound.sql`
7. `20261229060000_communications_whatsapp_preferences.sql`
8. `20261229070000_communication_channel_consent_governance.sql`
9. `20261230201000_allow_unpaid_gift_drafts_before_service_launch.sql`
10. `20261230203000_surprise_merchant_product_line_items.sql`
11. `20261231010000_digital_gift_composition_quotes.sql`
12. `20261231020000_route_aware_digital_gift_drafts.sql`
13. `20261231030000_merchant_product_digital_gift_collection_checkout.sql`
14. `20261231040000_merchant_product_collection_operations.sql`
15. `20261231050000_supplier_dispatch_operations.sql`
16. `20261231060000_merchant_gift_credit_redemption.sql`
17. `20261231070000_supplier_catalogue_offer_submission.sql`
18. `20261231080000_supplier_offer_change_requests.sql`
19. `20261231090000_supplier_invoice_and_settlement_ledger.sql`
20. `20261231100000_supplier_finance_admin_controls.sql`
21. `20261231110000_supplier_invoice_private_documents.sql`
22. `20261231120000_supplier_finance_reconciliation_reporting.sql`
23. `20270101010000_supplier_payment_evidence_verification.sql`
24. `20270102010000_seed_ready_made_digital_card_catalogue.sql`
25. `20270102020000_authorised_physical_card_print_file_release.sql`

## Edge Function deployment difference

- Active Edge Functions in the connected project: 85
- Edge Function entrypoints in the working branch: 147
- Branch entrypoints not found as active in the connected project: 62

The missing entrypoints are not an instruction to deploy all of them. Some are deliberately deferred or require external provider setup. The list must be classified by customer journey, operational need, launch flag and secret/configuration dependency before deployment.

Missing entrypoints identified:

- `admin-actions`
- `admin-communications-assignment`
- `admin-communications-attachment-quarantine`
- `admin-communications-email-reply`
- `admin-communications-identity-match`
- `admin-communications-inbox`
- `admin-communications-whatsapp-reply`
- `admin-recipient-portrait-moderation`
- `admin-seed-digital-card-catalogue`
- `admin-supplier-catalogue`
- `admin-supplier-finance`
- `approve-physical-card-production`
- `cleanup-expired-gift-media`
- `create-digital-gift-draft-from-quote`
- `create-merchant-gift-credit-redemption`
- `customer-communication-preferences`
- `generate-physical-card-proof`
- `gift-circle`
- `gift-this`
- `inspect-physical-card-production-artifact`
- `issue-gift-collection-pass`
- `issue-merchant-gift-credit-collection-pass`
- `issue-recipient-portrait-render-access`
- `list-digital-card-catalogue`
- `list-merchant-credits-redemption-cities`
- `list-merchant-credits-redemption-products`
- `merchant-gift-collection-orders`
- `merchant-gift-credit-redemption-orders`
- `partner-webhooks`
- `process-delivery`
- `process-notification-response`
- `process-recipient-portrait`
- `quote-digital-gift-composition`
- `recipient-gift-product-collection-status`
- `recipient-notification-preferences`
- `recipient-notification-provider-webhooks`
- `recipient-service-media`
- `regional-support`
- `register-physical-card-production-artifact`
- `release-physical-card-print-file`
- `render-signature-card`
- `request-service-media-access`
- `resend-inbound-webhook`
- `review-physical-card-proof`
- `rewario-intelligence-customer`
- `run-physical-card-preprint-gate`
- `send-notification`
- `send-recipient-notification`
- `send-voice-call`
- `supplier-catalogue-submit`
- `supplier-catalogue`
- `supplier-finance`
- `supplier-invoice-documents`
- `supplier-offer-change-request`
- `supplier-payment-evidence`
- `supplier-procurement-dispatch`
- `support-intelligence`
- `support-sla-scheduler`
- `verify-physical-card-production-artifact-integrity`
- `verify-service-media-access`
- `vtu-purchase`
- `whatsapp-inbound-webhook`

## High-priority deployment groups

1. **Digital gift creation and payment** — deploy and verify quote, draft, ready-made catalogue and card rendering endpoints together with the related migrations. The browser now has a secure checkout action, but payment remains blocked by server-side activation readiness and provider routing if required configuration is absent.
2. **Supplier finance** — invoice-document upload/review, supplier finance, settlement evidence and admin review endpoints depend on the missing finance migrations.
3. **Physical card production** — proof generation/review/approval, artifact registration, integrity verification, pre-print gate and admin release are not all active in the connected project. The trusted PDF converter itself is not configured or verified.
4. **Recipient portrait rendering** — upload exists, but moderation, processing and render-access endpoints are not all active. The portrait must not be presented as fully rendered on a production card until this path is deployed and tested.
5. **Merchant collection and Rewario Credit redemption** — the redemption/order/collection endpoints and migration chain must be deployed as one compatible release.
6. **Customer communications** — inbound email/WhatsApp, staff inbox, reply, consent and notification endpoints depend on the missing communications migrations and provider credentials.
7. **Operations and reconciliation** — supplier dispatch, support SLA scheduler, cleanup jobs and VTU purchase must be separately validated against their actual provider/configuration dependencies.

## Supabase advisor findings

Read-only advisors were run against the connected project:

- **Security warning:** leaked-password protection is disabled (one warning). Supabase documents this as an Auth setting under Authentication → Sign In / Providers → Email; it uses HaveIBeenPwned's Pwned Passwords check and is available on Pro plan and above. The connected project's plan entitlement was not verified, and this integration does not expose the Auth-config write action, so it was not changed. If the project is on Free, retain an 8+ character minimum and stronger password requirements as available mitigations; the advisor warning will remain until the plan supports the leaked-password feature.
- **Informational RLS result:** 178 tables have RLS enabled with no direct policies. This may be intentional for service-role/RPC-only tables; do not add broad client policies to silence the advisor. Review table-by-table access paths and RPC grants.
- **Informational performance results:** 301 foreign keys lack covering indexes and 378 indexes are currently unused. These are review candidates, not automatic migration instructions. Check query plans and workload before adding/removing indexes.
- **Health advisor:** no health lints were returned.

## Payment and credential gates

The code requires these server-side secrets for core digital gift payment and activation:

- `GIFT_CREDENTIAL_HASH_PEPPER`
- `GIFT_CREDENTIAL_ENCRYPTION_KEY`
- `GIFT_CREDENTIAL_ENCRYPTION_KEY_VERSION`
- `PAYSTACK_SECRET_KEY`
- `PAYSTACK_WEBHOOK_SIGNING_SECRET`
- `PAYSTACK_CALLBACK_URL`
- `FLUTTERWAVE_SECRET_KEY`
- `FLUTTERWAVE_REDIRECT_URL`

The physical production PDF callback additionally requires:

- `REWARIO_PRODUCTION_EXPORT_SECRET`
- `REWARIO_PRODUCTION_EXPORT_ATTESTATION_SECRET`

Secret values were not read or exposed during this audit. Provisioning status must be verified through the authorised secret-management interface before release. The print converter endpoint, printer-specific ICC profile and trusted signed converter attestation remain external production dependencies.

## Vercel branch and release boundary

- Current production deployment: `READY`, target `production`, branch `main`, commit `b25739c894082c7fdddad5258ce1278546830e0a`.
- Production URL: `https://rewario.vercel.app`.
- Current working preview: `READY`, commit `7d5fbe34a5c81acc00d3c0b021ee5e92ae7a1501`, preview URL `https://rewario-gr5i19gma-rewario.vercel.app`.
- PR #75 is open and draft; its base branch is `feat/supplier-invoice-and-settlement-reconciliation`, not `main`. It therefore is not yet the direct production release PR.
- The current production Create Gift page still has the old value-first introduction and does not contain the new secure-checkout action. The preview contains the card-first introduction and checkout action. These changes are not live on the production domain.

## Current customer-flow boundary

- The ready-made digital card catalogue is the intended first design path.
- The saved digital gift now offers a secure checkout action and persists its payment idempotency key before the network call.
- The payment return page verifies the recorded payment transaction with the provider-backed endpoint.
- No live payment was initiated during testing.
- Recipient portrait upload is not the same as approved card rendering.
- Physical Surprises print production is not complete until a trusted converter has generated a real PDF and the full approval, integrity and admin release path has been exercised against actual printer specifications.
- A preview deployment returning HTTP 200 is not end-to-end production acceptance.

## Release sequence

1. Finish code and regression tests on the working branch.
2. Rehearse the complete missing migration chain against a clean database (already a required CI gate); capture a backup and rollback/recovery plan for the connected project.
3. Classify and deploy only required Edge Functions in dependency order; keep explicitly deferred endpoints disabled.
4. Provision and verify provider secrets and callback URLs without exposing values.
5. Verify signup/email confirmation, gift draft, payment initiation, provider webhook, server-side payment verification, activation, notification and recipient reveal in a controlled test environment.
6. Deploy the physical PDF converter and printer-specific profile; verify actual PDFs, then test authorised admin release and reprint audit.
7. Run Supabase security/performance review, Vercel preview browser tests and post-deploy smoke checks.
8. Merge to the intended production base only after all gates pass; then perform a staged production deployment and verify it before promotion.

## Explicit non-actions

At audit time, no production migration was applied, no production Edge Function was deployed, no secret was changed, no live payment was made, no printer was dispatched, and no production Vercel deployment was promoted.
