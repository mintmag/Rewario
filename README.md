# Rewario

Rewario is a Nigeria-first gifting platform being built as a mobile-first Progressive Web App.

## Product principles
- **Everyday value services:** airtime, mobile data, electricity, TV subscriptions and other approved bill/value services remain core Rewario product lines, independently available from gifting.
- **Corporate gifting:** verified organisations will have a controlled co-branded card studio, company identity/logo/brand colours, reusable campaign templates and governed single/bulk gifting workflows.
- **Rewario Gifts:** value-first digital gifting. A sender can send Rewario Credit with a personal message; the recipient chooses eligible redemption options independently.
- **Rewario Surprises:** a separate physical gifting service. A personalized printed card can be the complete gift and can be delivered in Rewario-branded packaging.
- **Gift Concierge:** optional guidance, never a required part of sending a gift.
- **Security:** gift reveal credentials and redemption secrets are separate; private customer data is never cached offline.
- **Payments:** Paystack primary in Nigeria, Flutterwave secondary. No silent provider failover.
- No cryptocurrency or token functionality is included.

## Frontend configuration
1. Edit `js/runtime-config.js`.
2. Set `supabaseUrl` to the Supabase Project URL.
3. Set `supabasePublishableKey` to the Supabase Publishable key (legacy anon key temporarily accepted).
4. Never put a Supabase secret/service-role key, payment secret, webhook secret or provider credential in browser files.
5. In Supabase Auth URL Configuration, set the deployed website as Site URL and allow:
   - `/auth/callback.html`
   - `/auth/reset-password.html`

The committed runtime config intentionally contains empty values. No live credentials are stored here.

## Current implementation
- Public landing page and mobile-first design system.
- Customer sign-up, sign-in, email confirmation callback, password reset and password update screens.
- Authenticated customer dashboard with sender gift history, delivery/opening/redemption lifecycle milestones and notification inbox.
- Authenticated customer profile screen with own-row profile reads and updates.
- Profile service authenticates using the injected Supabase client, scopes operations to the verified user, and forwards only an explicit profile-field allow-list.
- Account-free recipient gift reveal using a separate reveal PIN, HMAC verification, rate limiting and short-lived reveal sessions.
- Separate redemption-secret verification and short-lived redemption authorization.
- Public recipient redemption-options and order-reservation APIs, plus a split-value redemption interface and recipient redemption-status history. Value is debited only after trusted fulfilment confirmation.
- PWA manifest, premium champagne-gold integrated ribbon-R app icon, signature Rewario envelope seal, service worker and offline fallback.
- Official integrated ribbon-R primary logo and light variant; matching signature ribbon-R app icon and premium burgundy-and-gold envelope seal.
- Optional shared AI Message Studio contract and Rewario Gifts create/refine controls. AI generation remains unavailable until a provider endpoint, API key and model are configured as server-side Supabase secrets; manual message writing remains available.
- Private customer/admin pages are network-only; authenticated data is not cached.

## Controlled production release

The project URL is recorded in `js/runtime-config.js`, but the browser publishable key remains intentionally blank until the project API settings are verified. No service-role key or payment-provider secret is committed.

The production migration release is manual and guarded:
1. Add GitHub Actions secrets `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_URL` to the `production` environment. `SUPABASE_DB_URL` must be the Session pooler connection URI for project `ooofhmczghtfziwefhpq`, using the `postgres.ooofhmczghtfziwefhpq` username and port `5432`.
2. Open Actions → Rewario Production Supabase Migration Release.
3. Run the workflow from the branch containing the reviewed migration chain and explicitly set `confirm_production_deploy=true` and `confirm_project_ref=ooofhmczghtfziwefhpq`.
4. The workflow previews the exact migration plan, applies the repository migration chain, then verifies the 108-migration history, core tables, NGN, public-table RLS, disabled-by-default service launch states and private Rewards fulfilment access. It does not deploy Edge Functions or activate payment, VTU, notification or fulfilment providers.

Do not add service-role keys, database passwords, payment keys or webhook secrets to browser files or Git history. Payment and notification providers remain inactive until their individual server-side secrets and routes are deliberately configured.

## Backend and deployment
Supabase migrations and Edge Functions are under `supabase/`. The backend includes payment integrity, gift creation/activation, notification delivery, provider callbacks and inbox security. The feature branch is not production. The production migration workflow targets the connected project only after its exact project-reference confirmation and valid Session pooler secret; Edge Function deployment, provider activation and production secret configuration remain separate controlled operations.

Sender gift history includes a manual status refresh so customers can retrieve the latest server-confirmed gift lifecycle and remaining-value information without relying on a page reload.

Sender gift lifecycle history also displays the available activation, refund and cancellation timestamps, alongside scheduling, delivery, opening and full-redemption milestones.

Sender gift cards provide a copy-reference action for support conversations. The reference is not a gift credential; reveal PINs and redemption secrets must never be shared with support or other people.

Sender gift history refresh is resilient to temporary network failures and keeps the last successfully loaded records visible when a manual refresh cannot complete.

Sender gift history refresh now has regression tests for failed-refresh recovery, pagination restoration, successful page replacement and status-filter isolation.

The complete Supabase migration chain has a dedicated clean-stack bootstrap workflow. It validates the migration chain, required core tables, NGN currency initialization and public-table RLS coverage using an isolated local Supabase stack; it does not connect to or modify the live project. The workflow now expects 108 migrations and includes the recipient-portrait moderation smoke test. The earlier recorded successful bootstrap covered 93 migrations at commit `03b4be90121a89155905f63067f4c5abdc485395`; the expanded 103-migration chain still requires a fresh CI run before it is considered validated. This does not apply anything to the hosted project.

The first full-chain bootstrap exposed and corrected an apostrophe-escaping defect in the Valentine's Day gift-design seed (Stage 9.5.61). The clean-stack bootstrap subsequently completed successfully: the isolated local Supabase stack started, the complete migration chain applied, and migration history, required core tables, NGN initialization and public-table RLS checks passed. No live Supabase database was modified.

Customer authentication screens use allow-listed, user-safe error messages rather than displaying raw provider diagnostics (Stage 9.5.65).

The customer account profile foundation was implemented in Stage 9.5.66. Stage 9.5.67 hardens the profile service by verifying identity through the same injected Supabase client used for profile queries, rejecting whitespace-only optional names, and adding dedicated regression tests for identity scoping, field allow-listing and invalid input.

- **Stage 9.5.69 — Gift checkout session protection:** gift creation form gated on verified authentication, explicit sign-out handling, and payment-return verification gated on an authenticated session. See `docs/STAGE-9.5.69-GIFT-CHECKOUT-SESSION-PROTECTION.md`.
- **Stage 9.5.68 — Customer session lifecycle hardening:** verified session checks on customer profile pages, explicit sign-out handling on dashboard/profile, and Deno regression coverage for session restoration and sign-out events. See `docs/STAGE-9.5.68-CUSTOMER-SESSION-LIFECYCLE.md`.

## Stage 9.5.70 — Recipient Redemption Retry Recovery

Fixed a recipient-side recovery error when the server rejects an idempotency key already bound to different order details. The client now clears the stale per-gift retry record through the existing idempotency helper, allowing the next attempt to obtain a fresh key. See `docs/STAGE-9.5.70-RECIPIENT-REDEMPTION-RETRY-RECOVERY.md`.

## Stage 9.5.71 — Rewario Surprises Card-Only Order Contract

Added a strict server-side request contract and Deno regression tests for sending a personalized printed card without requiring a physical product. The contract enforces recipient delivery details, privacy defaults and explicit consent for pre-delivery calls; product procurement order types remain unavailable until their pricing and fulfilment workflows are implemented. See `docs/STAGE-9.5.71-SURPRISE-CARD-ORDER-CONTRACT.md`.


## Stage 9.5.72 — Rewario Surprises card-only order draft API

- Added the authenticated `create-surprise-order` Edge Function for the currently supported `card_only` order type.
- Uses the shared strict request parser, verified Supabase user identity, persistent per-user rate limiting, persistent idempotency, deterministic order references, and audit recording.
- Stores recipient delivery details and physical-card personalisation in the existing `surprise_orders` schema. The database's order-created event trigger records the initial draft event.
- The endpoint creates an unpaid `draft` only. Pricing is explicitly marked `not_yet_calculated`; it does not quote a fee, create a payment, initiate printing/packaging/delivery, or contact the recipient.
- Product-only and product-plus-card requests remain rejected. No database migration was applied to the connected Supabase project and the Edge Function was not deployed.


## Stage 9.5.73 — Rewario Surprises trusted card pricing engine

- Added a pure server-side calculator for explicit card, printing, packaging, delivery, service, other, tax and discount components.
- Uses integer NGN kobo throughout; rejects malformed/fractional amounts, missing or duplicate components, invalid quote windows and discounts above the gross amount.
- Produces an auditable, versioned line-item pricing snapshot with pricing-rule provenance.
- This is the calculation core only. Active rule selection, delivery-zone validation, quote persistence and checkout remain subsequent stages; no fees are invented or seeded.


## Stage 9.5.74 — Rewario Surprises trusted pricing source audit

- Verified the existing print, packaging, delivery-zone and generic quote schemas against the card-only order intake.
- Recorded the missing customer option selections, unconfigured Surprises pricing-rule catalogue, unresolved fee allocation and atomic quote-persistence requirements.
- Established fail-closed requirements for location matching, active rules, explicit zero-value components, NGN kobo, quote ownership, idempotency and expiry.
- No commercial prices were invented, no quote endpoint was exposed, and no live Supabase changes were made. See `docs/STAGE-9.5.74-SURPRISE-PRICING-SOURCE-AUDIT.md`.

## Master product architecture and feature preservation

The complete approved product boundaries, digital and physical envelope/card experiences, gifting journeys, shared capabilities, admin architecture, security rules, deferred features and delivery sequencing are recorded in [`docs/MASTER-PRODUCT-ARCHITECTURE-FEATURE-REGISTER.md`](docs/MASTER-PRODUCT-ARCHITECTURE-FEATURE-REGISTER.md). This register is the preservation checklist for future implementation stages; deferred capabilities remain on the roadmap and must not be treated as removed.

## Stage 9.5.75 — Master feature preservation and design audit

Established the binding Rewario feature register and audited digital envelope/card and physical card/envelope/packaging journeys. The audit records the current implementation gaps and next dependencies; it does not misrepresent design schemas or placeholders as completed customer experiences. See [`docs/STAGE-9.5.75-MASTER-FEATURE-PRESERVATION-AUDIT.md`](docs/STAGE-9.5.75-MASTER-FEATURE-PRESERVATION-AUDIT.md).


## Stage 9.5.76 — Digital envelope catalogue and renderer contract

Defined the separate digital-envelope catalogue and renderer boundary alongside the existing inner gift-card catalogue. The contract specifies independent design versions and immutable snapshots, exterior/flap/seal/interior asset roles, safe structured renderer configuration, sender-side selection and preview, post-PIN recipient opening, reduced-motion/accessibility behavior and security acceptance tests. This is a specification stage only: no migration, catalogue API, UI, animation or live Supabase change is claimed. See [`docs/STAGE-9.5.76-DIGITAL-ENVELOPE-CATALOGUE-AND-RENDERER-CONTRACT.md`](docs/STAGE-9.5.76-DIGITAL-ENVELOPE-CATALOGUE-AND-RENDERER-CONTRACT.md).


Stage 9.5.76 also adds a pure server-side envelope contract validator and regression suite. It rejects unsupported renderer configuration, missing required envelope layers, unsafe storage paths and unsupported MIME types, and designs that are not published/active or that cross into physical Surprises. The validator is not yet connected to a database catalogue or customer journey; see the stage document for the implementation boundary.

The Stage 9.5.76 envelope helper now also constructs a validated versioned snapshot from trusted catalogue data, including allow-listed personalisation and private storage object references. The catalogue schema and live gift-draft integration remain pending; no live Supabase schema has been changed.


## Stage 9.5.77 — Search visibility and SEO architecture

Added a foundational SEO architecture for Rewario's public website and PWA entry points. It covers crawlable public pages, rendering, metadata, canonical URLs, sitemaps, robots/indexing controls, structured data, Nigeria-first content, mobile performance/Core Web Vitals, webmaster measurement and strict exclusion of private gift/account/admin content. SEO is a quality and continuous-improvement discipline; no search ranking is guaranteed. This is a specification stage, not a claim that SEO implementation or production webmaster setup is complete. See [the SEO architecture](docs/STAGE-9.5.77-SEARCH-VISIBILITY-AND-SEO-ARCHITECTURE.md).


## Stage 9.5.78 — SEO baseline audit

Audited the existing homepage, robots policy, manifest, service worker, reveal/auth/customer pages and sitemap placeholder. Confirmed the current site has a useful static homepage and PWA foundation, but no valid XML sitemap, no established canonical domain, no social/structured metadata, and no explicit noindex treatment on the guest gift-reveal page. SEO remediation and public content expansion remain outstanding; no production domain or webmaster account was assumed. See [the SEO baseline audit](docs/STAGE-9.5.78-SEO-BASELINE-AUDIT.md).


Initial SEO indexing safeguards have also been applied: the guest gift-reveal page and all current authentication pages carry noindex/nofollow metadata, and robots.txt no longer blocks crawlers from observing the authentication-page directive. Customer/admin crawl policy remains a separate audited item; robots.txt is not access control. Canonical and sitemap URLs await confirmation of Rewario's production domain.


## Stage 9.5.79 — Digital envelope catalogue integration contract

Added a trusted server-side adapter for the proposed digital-envelope catalogue row shape. It resolves only published, active, available digital-Gifts designs and creates the existing validated immutable-at-capture snapshot. Regression tests cover invalid design states, cross-service catalogue use, malformed assets, missing required layers, invalid renderer configuration and availability/version checks. The adapter is not yet connected to a database query or sender UI because the catalogue schema migration has not been generated. See [the integration contract](docs/STAGE-9.5.79-DIGITAL-ENVELOPE-CATALOGUE-INTEGRATION.md).

## Stage 9.5.80 — Security-first architecture and release gates

Established a binding security threat model and release-gate specification for Rewario. It covers payment-card data minimisation and provider-hosted checkout, authentication/MFA, object-level authorization, database grants and RLS, secrets, financial-ledger integrity, webhook replay protection, private storage, PWA caching, admin/merchant boundaries, abuse controls, monitoring, incident response, backups and independent penetration testing. It explicitly prohibits collecting/storing card numbers, CVVs or card PINs and requires separate approval for production operations. This is an architecture and implementation baseline, not a claim that the application has already passed a security audit. See `docs/STAGE-9.5.80-SECURITY-FIRST-ARCHITECTURE-AND-RELEASE-GATES.md`.

## Stage 9.5.81 — Connected Supabase security baseline audit

Performed a read-only inspection of the connected REWARIO Supabase project. It currently has no Rewario migration history and no application tables in the inspected `public`/`private` schemas. Security and Performance Advisors returned zero lints, but this is not an application security clearance because the application schema is not deployed. The audit identified broad default privileges for `anon` and `authenticated` on future public tables, sequences and functions under the inspected object owners. This must be corrected through a tracked migration and tested before deploying the application schema. No live database settings, grants, tables, migrations, secrets or data were changed. See `docs/STAGE-9.5.81-CONNECTED-SUPABASE-SECURITY-BASELINE-AUDIT.md`.


## Stage 9.5.82 — Public-schema default privilege hardening plan

Prepared the controlled migration and verification requirements for removing broad future-object defaults from `postgres`-created `public` objects. Supabase documents that `supabase_admin` defaults are platform-managed and cannot be changed by customers, so Rewario must keep application object creation under the controlled `postgres` migration owner, verify Data API auto-exposure settings, and monitor ownership. The migration must be generated with the Supabase CLI and validated against the complete clean local migration chain before any live deployment. This stage is a plan only; no live database privileges or schema were changed. See [the hardening plan](docs/STAGE-9.5.82-PUBLIC-DEFAULT-PRIVILEGE-HARDENING-PLAN.md).


## Stage 9.5.83 — Public default-privilege hardening

Added migration 056 to remove broad default table, sequence and function grants from future `postgres`-owned public objects, revoke the global default function EXECUTE grant to `PUBLIC`, and remove direct execution rights from the migration-047 SECURITY DEFINER redemption-country trigger helper. The existing trigger remains the only intended invocation path for that helper.

The clean-bootstrap workflow now runs the dedicated disposable-object regression probe after the full migration chain. The probe verifies future table/sequence/function privileges for `anon`, `authenticated`, `service_role` and `PUBLIC`, checks the trigger helper's direct-execution boundary, and exercises the installed trigger after the revoke. The expected migration count is 57.

This is repository work only. It does not change hosted Supabase privileges or settings, and it does not enable either customer-facing service. The CI clean-stack run must pass before the migration is considered validated.


## Stage 9.5.87 — Rewario Physical Card Collection and Size Selection Contract

Confirmed the physical-card brand and catalogue contract: the physical card collection uses the same Rewario gift-card identity, offers multiple occasion-led designs, and gives senders Standard, Large, Giant and Mega-Giant size tiers. Each tier must resolve to a real, active print specification; exact dimensions, materials, availability and prices are not invented. The card design, print-size option, physical envelope and packaging remain distinct selections, with immutable order snapshots and trusted server-side pricing. This is a specification stage; catalogue publication, customer UI, migrations, hosted deployment and production fulfilment are not claimed. See docs/STAGE-9.5.87-PHYSICAL-CARD-COLLECTION-AND-SIZE-SELECTION.md.


## Stage 9.5.88 — Customer-safe physical card catalogue API

Added migration 057 with explicit Standard, Large, Giant and Mega-Giant physical print size tiers and a customer-publication gate that defaults off. Added a rate-limited customer-safe catalogue endpoint returning published physical-surprise designs, eligible configured print specifications and compatible card-only packaging metadata without exposing internal print/packaging costs. Final retail pricing remains quote-required and no unverified card designs, dimensions or prices are seeded. Clean-bootstrap verification now expects 57 migrations and checks the catalogue access boundary. No hosted Supabase migration or Edge Function deployment is claimed.


## Stage 9.5.89 — Admin Physical Card Catalogue Manager

Added the privileged physical-card catalogue manager for design publication, print-specification production readiness and customer-selectable print options. Every change is recorded atomically with its audit event. Customer visibility requires an active published physical-card design and an active NG/NGN print option linked to an explicitly verified production-ready specification. No print dimensions, supplier capabilities, designs or prices are invented. See [Stage 9.5.89](docs/STAGE-9.5.89-ADMIN-PHYSICAL-CARD-CATALOGUE-MANAGER.md). No production Supabase migration or Edge Function deployment is claimed.

## Customer service and support

Customer service is a platform-wide requirement across airtime/data and bill services, payments, Rewario Gifts, Rewario Surprises, corporate gifting, marketplace and delivery. The intended support system includes a searchable help centre, authenticated transaction-linked support cases, unique case references, customer-visible status and replies, staff queues and assignment, SLA tracking, escalation, privacy-safe notifications, and configurable WhatsApp/email/telephone/in-platform channels. Regional support contacts are scoped by geography and role. Support staff do not automatically receive refund, reversal, fulfilment or unrestricted administrator permissions. Customers must never be asked to submit card security codes, passwords, OTPs, gift reveal PINs or redemption secrets. Full implementation and production channel activation are tracked separately; no unverified contact endpoint is represented as live.


## Customer support implementation status

The database already contains the regional support and ticket foundation from migration 018. Stage 9.5.116 begins wiring it into the application: atomic ticket intake, authenticated customer case history and a browser service wrapper. Customer-facing support pages, customer replies, staff case management, SLA automation, attachments and live WhatsApp/email/telephone channels remain under development. Do not treat the support service as production-ready until the full migration bootstrap, security tests and customer/staff workflows pass.


Stage 9.5.117 adds authenticated customer replies to existing support cases. Replies are ownership-checked and written atomically with their case event; resolved cases reopen, while closed/cancelled cases reject new replies. Staff case handling and external support channels remain under development.


## Stage 9.5.118 — Staff support queue foundation

The staff support workspace now has a dedicated `/admin/support/` page and an authenticated read-only queue endpoint. Access is verified against Rewario's server-side role/permission catalogue; non-global staff are restricted to cases assigned directly to them or to their active support teams. The staff queue includes case status, priority, customer-safe identifying information, conversation history and internal notes. The customer API continues to exclude internal notes. This stage deliberately does not enable staff replies, assignment changes, status transitions, refunds, reversals, fulfilment actions, SLA automation, attachment access or external support channels. Those require separate audited, permission-scoped workflows.

The migration bootstrap smoke test was expanded to verify the complete migration chain and merchant evidence privacy. The latest merchant evidence stage is still awaiting CI verification; production Supabase has not been changed.


## Stage 9.5.125 — Private merchant verification evidence

The merchant governance workspace now supports private business-document uploads and staff evidence review. Documents are stored in a dedicated private Storage bucket, limited to PDF/JPEG/PNG/WebP and 10 MB, with server-side file-signature and SHA-256 validation. Upload sessions are idempotent and case-bound; staff-only download links expire after 60 seconds. Evidence acceptance/rejection is audited, and the uploader cannot review their own submission. This stage does not verify or activate merchants, execute agreements, or enable store/listing changes. Antivirus scanning and automated authenticity checks remain future work. The 63-migration clean bootstrap and evidence security smoke test passed in CI run 50660250600 (commit feee45acd40a21503f397ee7ffcaf1db6f4a8066).


## Stage 9.5.126 — Maker-checker merchant verification decisions

Merchant verification now has a separate proposal and independent checker-approval workflow. Marketplace Managers can propose a verified/rejected outcome with a reason code and due-diligence summary; the checker must be a different authorised administrator and cannot be the case opener. Returning a proposal leaves merchant state unchanged. A checker-approved result updates only verification status and case decision; merchant_status remains pending and agreement_status remains not_signed. Checker authority is a separate permission and is not granted to marketplace managers by default. Delegated checkers have read-only access to the merchant governance and evidence workspace. The 64-migration bootstrap and Stage 9.5.126 SQL smoke test passed in CI run 50661966136.


## Stage 9.5.127 — Merchant agreement lifecycle and activation gates

Merchant participation agreements now have a private, versioned lifecycle. Staff upload the legal-approved issued PDF and later the merchant-signed copy; the signed document is SHA-256 hashed and held in a private PDF-only bucket. An independent checker, different from the issuer and signed-copy uploader, must verify the signed copy. Verification does not activate the merchant. A separate privileged activation action requires verified merchant status and a current signed agreement. Expiry and termination block activation, and termination disables the merchant account. No e-signature provider or automatic expiry worker is activated. The 65-migration bootstrap and agreement lifecycle smoke test passed in CI run 50664086598.


## Stage 9.5.128 — Merchant store and retail listing governance

Added audited merchant store registration and retail product listing workflows. Only active, verified merchants with signed agreements may register Nigerian store locations. Stores start pending and require separate approval. Staff can create retail listings against published Rewario Marketplace products, record NGN retail prices, availability and fulfilment modes, and submit listings for review. Publication requires a verified merchant, active store, signed agreement, eligible product and fresh price/availability confirmation. Updates return listings to review; suspending or closing a store suspends its published listings. Direct service-role table writes are revoked; all changes use permission-checked, atomic, audited RPCs. The new authenticated workspace is at /admin/merchant-stores/. The corrected 66-migration bootstrap, Stage 9.5.128 SQL smoke test and production release smoke contract passed in CI run 50674524275. No production migration or deployment was performed.


## Stage 9.5.129 — Merchant portal access and team invitations

Added private merchant memberships and invitations with five tenant roles: owner, administrator, catalog manager, store manager and viewer. Rewario Super Admin invites the initial owner after the merchant is active, verified and contracted. Owners and administrators can invite only roles within their authority. Invitation tokens are cryptographically random, stored only as SHA-256 hashes, expire after 72 hours, require a matching email-verified Rewario account and can be revoked. Acceptance is atomic and safely replayable by the same account. Append-only merchant activity events record invitation creation, acceptance and revocation.

The read-only partner workspace is available at /merchant-portal/ and invitation acceptance at /merchant-portal/accept.html. It shows only the signed-in user's merchant account, stores, listings and authorised team records. Invitation tokens are shown once for manual delivery through a verified private channel; no email/WhatsApp provider is configured. Store/listing editing, catalogue imports and inventory sync remain future stages. The 67-migration bootstrap and tenant/invitation SQL smoke tests passed in CI run 50676465195; shared Edge/JavaScript checks passed in run 50676724161. No production migration, deployment or live invitation was performed.


## Stage 9.5.130 — Merchant self-service store and listing submissions

Verified merchant partners can now submit new store locations and create/edit their retail product listings through the authenticated merchant portal. Store managers manage locations; catalog managers manage product listings; owners and administrators manage both. Every new or changed store/listing remains pending Rewario review—merchant users cannot approve or publish their own records. Listing products must be published Rewario Marketplace products; gift eligibility is validated against the canonical product. NGN minor-unit pricing, availability and delivery/collection modes are validated server-side. Create operations are idempotent; updates use optimistic concurrency checks. All changes create immutable merchant activity events. CSV/feed imports and live inventory sync remain future stages. The 68-migration bootstrap, merchant self-service SQL smoke test and production release smoke contract passed in CI run 50678272797. Shared Edge Function and browser JavaScript checks passed in run 50678277664. No production migration or deployment was performed.


## Stage 9.5.131 — Private supplier onboarding and governance

Added a private supplier register at /admin/suppliers/ and a controlled onboarding workflow. Supplier records begin pending, unverified and not contracted, with an associated private verification case. Supplier and procurement identities remain separate from customer-facing merchants. The register omits tax identifiers, registration numbers, business contacts, private addresses, internal notes, commission terms and procurement costs. Supplier creation is atomic, idempotent and audited. Direct service-role table writes to suppliers, supplier members, supplier offers, supplier submissions and supplier price history are revoked; future mutations must use tenant-checked RPCs. Supplier verification/evidence, agreement lifecycle, activation, member invitations, portal access, offers and catalogue imports remain future stages. The 69-migration CI verification is pending. No supplier records were seeded and no production migration or deployment was performed.


## Stage 9.5.210 — Standalone airtime preview validation

Added a shared pure validation contract for Nigerian mobile numbers and airtime preview requests. The customer airtime/data page now uses the shared mobile-number and amount validators. The contract returns a preview-only descriptor and does not initiate payment or provider fulfilment. Data bundle choices continue to come from the authenticated server catalogue; no bundle or price is fabricated. Regression coverage was extended. CI verification is pending. See [Stage 9.5.210](docs/STAGE-9.5.210-STANDALONE-AIRTIME-PREVIEW-VALIDATION.md).

## Code-first completion status — 23 December 2026

- The governing delivery plan is `docs/IMPLEMENTATION-SEQUENCE-CODE-FIRST-PARTNER-READY.md`.
- Current development branch: `feature/rewario-architecture-continuation`.
- Current branch snapshot: current tracked-file snapshot, 103 migrations, 93 Edge Function entry points, 92 test/spec files and 207 stage/architecture documents.
- The complete 93-migration chain passed the isolated local Supabase bootstrap at commit `03b4be90121a89155905f63067f4c5abdc485395`.
- The hosted Supabase project has not been migrated. No production provider, scheduler, payment, courier or voice-call integration is activated.
- Legacy and future Edge Function entry points that do not yet have a complete authorised workflow now return explicit fail-closed unavailable responses; they do not simulate successful transactions. Gift Circle remains deferred.
- The landing-page envelope/card animation and temporary physical print-stock pause/resume controls are in the development branch; the latter requires migration 093 before it can operate against the hosted database.
- Continue closing customer, corporate, merchant/supplier, administration and fulfilment application journeys before expanding the schema/migration programme. See the current audit and completion sequence documents for the remaining work.



## Stage 9.5.211 — Shared bill preview validation

Added shared, immutable preview-only validation for electricity, television and internet bill requests. The customer page uses the shared contract to validate account references, meter type and NGN amount before displaying a request summary. Provider/package values remain unverified until approved catalogues are available; no biller is contacted and no payment is initiated. Regression coverage added; CI verification is pending. See [Stage 9.5.211](docs/STAGE-9.5.211-SHARED-BILL-PREVIEW-VALIDATION.md).


## Stage 9.5.212 — Customer value transaction history and status experience

Improved customer airtime/data history with manual refresh, explicit transaction-state explanations, safe completion timestamps, short references, overlapping-request protection and Nigerian recipient-number masking. Status requery remains limited to the authenticated customer's unresolved transactions; unknown outcomes are not represented as successful. Added regression coverage. No provider activation, payment flow, database migration or production deployment was introduced. See [Stage 9.5.212](docs/STAGE-9.5.212-CUSTOMER-VALUE-TRANSACTION-HISTORY-STATUS.md).

## Stage 9.5.213 — Recipient portrait personalisation architecture

Specified optional recipient-photo personalisation for both digital Rewario Gifts and physical Rewario Surprises cards. The design includes portrait crop/reposition and layout presets, consistent digital and print previews, corporate appreciation support, print-resolution checks, private storage, sender permission confirmation, restricted access, proof revisions and retention/deletion controls. No photo-storage bucket, migration, provider integration or production workflow was activated; implementation follows the staged code-first sequence. See [Stage 9.5.213](docs/STAGE-9.5.213-RECIPIENT-PORTRAIT-PERSONALISATION.md).

## Stage 9.5.214 — Optional recipient portrait composer

Added optional recipient-photo selection, local preview, three layout presets, remove/replace controls, file-type/size/dimension validation, print-resolution advisory and permission confirmation to both digital Gifts and physical Surprises. The image remains local-only and is not uploaded or attached to a saved draft until the private storage and authorised rendering workflow is implemented. No migration or production deployment was performed. See [Stage 9.5.214](docs/STAGE-9.5.214-OPTIONAL-RECIPIENT-PORTRAIT-COMPOSER.md).


## Stage 9.5.215 — Recipient Portrait Security Foundation

The recipient portrait security foundation is documented in `docs/STAGE-9.5.215-RECIPIENT-PORTRAIT-SECURITY-FOUNDATION.md`. It adds a deferred schema migration and server-side JPEG/PNG/WebP signature and dimension validation. The customer composers remain local-preview-only. An authenticated upload-session Edge Function and an internal ImageScript sanitisation worker are now in the codebase. The worker rejects animated or malformed images, creates a metadata-free WebP derivative with bounded dimensions, and keeps it private pending moderation. The function is not deployed, the UI is not connected, and migration 095 has not been applied. Moderation decisions, signed access, retention/deletion and renderer/print integration remain required.


## Stage 9.5.216 — Private Recipient Portrait Sanitisation Worker

See `docs/STAGE-9.5.216-PRIVATE-RECIPIENT-PORTRAIT-SANITISATION.md`. A secret-authenticated internal worker now sanitises queued portrait images into bounded WebP derivatives using pinned ImageScript. It rejects animated/malformed inputs, applies orientation, strips source metadata through fresh encoding, and leaves every derivative private with moderation pending. The worker is not deployed or scheduled, the customer UI is not connected, and migration 095 remains unapplied. Staff moderation, maker-checker audit, signed access, retention and renderer/print integration remain future stages.


## Stage 9.5.218 — Customer recipient portrait upload integration

Connected the optional portrait composer to the authenticated upload-session endpoint after a digital gift or physical card draft is saved. The client uploads directly to the private portrait bucket using a short-lived signed upload token, then confirms the upload; the backend verifies the draft owner, file signature and size before queuing sanitisation. The digital Gifts and physical Surprises journeys now provide an in-session retry control if portrait upload fails, without creating a duplicate gift or order. The UI clearly states that uploaded portraits remain unavailable until sanitisation, independent moderation approval and a separate secure rendering/print workflow. The feature is code-only: migration 095/096 and Edge Functions are not deployed, and no hosted Supabase resources have been changed. See [Stage 9.5.218](docs/STAGE-9.5.218-CUSTOMER-PORTRAIT-UPLOAD-INTEGRATION.md).

## Stage 9.5.217 — Recipient Portrait Moderation and Approval

Added a permission-gated staff moderation queue and independent maker-checker decisions for sanitized recipient portraits. The uploader cannot approve their own image. Decisions are recorded in an append-only database event log; rejection detaches the image from active card attachments. Approval does not expose the image: portraits remain private until a separate audited access workflow is implemented. Migration 096 and the moderation Edge Function are code-only and are not deployed or applied to hosted Supabase.


## Stage 9.5.219 — Approved portrait access and rendering foundation

Added a dedicated internal renderer-access endpoint for recipient portraits. It checks active attachment, source context, uploader ownership, gift/order lifecycle, sanitisation completion, independent moderation approval and private storage before issuing a 45-second signed URL to a trusted worker. A new append-only private audit table records issued, blocked and failed access decisions without storing signed URLs or storage paths. Digital preview/render and physical preview/print-proof purposes have separate lifecycle gates. Migration 097, policy tests, endpoint regression tests and SQL smoke checks are code-only; the actual digital card compositor, physical print-proof generator, worker deployment and secret provisioning remain future steps. No hosted Supabase migration or function deployment was performed. See [Stage 9.5.219](docs/STAGE-9.5.219-APPROVED-PORTRAIT-ACCESS-AND-RENDERING-FOUNDATION.md).



### Stage 9.5.220 — Physical Card Print-Proof Geometry and Content Safety

- Added `supabase/functions/_shared/physical-card-proof.ts` for trusted trim/bleed/safe-area geometry and proof-content validation.
- Added tests for DPI, print dimensions, text safety and approved/sanitised portrait gating.
- Renderer, proof approval and print dispatch remain subsequent stages; no hosted migration or print provider is activated.


### Stage 9.5.221 — Multi-Gateway Payment Governance and Primary Routing

- Added an admin workspace to register future gateway routes, enable or disable adapter-backed routes and switch the primary gateway per country/currency/payment method.
- Gift checkout now resolves the configured primary route when no explicit provider is selected; existing payment assignments remain immutable.
- Added provider-neutral route policy, an explicit server-side adapter registry, atomic service-role-only route controls and append-only audit.
- New gateway records remain disabled/non-primary until a reviewed adapter and server secret are installed. No automatic failover, live migration or provider activation is enabled.

 
## Stage 9.5.223 — Rewario signature portrait card and brand correction

- Added a single flat 600 × 840 (5:7) Rewario signature card artwork family with distinct front, inside and back SVGs.
- Replaced the customer physical-card preview's landscape book-style mockup with the correct portrait card shape and preserved the same proportions on each side.
- Replaced the recipient's book-fold spread with the portrait card that appears after the sealed envelope opens.
- Kept the supplied decorated closed-envelope artwork on the landing page; the homepage remains closed and uses its gift bounce/splash. The recipient reveal has its own envelope-opening animation.
- Print-proof geometry now rejects incompatible trim ratios and includes proportional artwork placement; actual trim dimensions must still be confirmed by the printer.
- Added regression coverage for portrait ratio, no-stretch placement and the envelope/card separation. No migration, printer dispatch or production deployment was performed.


## Stage 9.5.224 — Recipient physical card emergence

The recipient reveal now animates the actual 5:7 portrait greeting card as a child of the envelope scene. The card is layered behind the envelope pocket and flap, rises out of the pocket after the wax seal releases and flap opens, then the same DOM card is moved into the full-size reading scene. It is not represented by a separate placeholder slip and does not jump directly from a closed envelope to a completed card. The reduced-motion path moves the same card directly into the readable scene. Regression coverage checks the markup layering, reparenting, animation keyframes, and sequence timing.

## Stage 9.5.225 — Signature card composition engine

Added a renderer-agnostic SVG compositor for the single 600 × 840 (5:7) signature card. It composes the selected front/inside/back artwork with sender and recipient names, gift-value labels, preserved message line breaks and optional approved WebP portrait presentation. User text is XML-escaped and bounded; portrait input is restricted to a bounded WebP data URI supplied by the trusted private rendering workflow. This compositor does not change or bypass the recipient envelope reveal: the actual card must still emerge visibly from inside the envelope before moving into the full-size reading scene. The deployed renderer, immutable print-proof workflow and printer dispatch remain separate work. No hosted migration or deployment was performed. See [Stage 9.5.225](docs/STAGE-9.5.225-SIGNATURE-CARD-COMPOSITION-ENGINE.md).

## Stage 9.5.228 — Private physical-card proof generation

Added the authenticated `generate-physical-card-proof` Edge Function. It checks staff permission, payment/order eligibility and the active production-ready print specification; renders the canonical front, inside and back card faces through the trusted renderer; and stores a review-only SVG proof sheet in private, non-overwritable storage. The proof includes trim/crop and safe-area guides, preserves the card artwork proportions, and creates an immutable revision record. Approval remains pending and print dispatch is not enabled. This is a review SVG, not a print-ready PDF or CMYK production file. No hosted migration or deployment was performed; Deno tests are added but unexecuted. See [Stage 9.5.228](docs/STAGE-9.5.228-PRIVATE-PHYSICAL-CARD-PROOF-GENERATION.md).

## Stage 9.5.227 — Immutable physical card proof revisions

Added a deterministic proof-revision contract that binds the print job, revision number, validated print geometry and content, approved artwork digest, rendered proof digest and private artifact reference into a canonical SHA-256 revision hash. Approval must identify an authenticated reviewer and confirm the exact hash reviewed; stale approvals and public artifact URLs are rejected. Each content or artwork change requires a new revision and fresh approval. This stage adds the immutable record and approval-binding logic only; PDF generation, database persistence, sender/admin approval workflows, print-queue insertion and printer dispatch remain gated future work. The recipient's actual-card emergence from the opened envelope remains unchanged. See [Stage 9.5.227](docs/STAGE-9.5.227-IMMUTABLE-PHYSICAL-CARD-PROOF-REVISIONS.md). Deno tests were added but have not been executed in this environment.

## Stage 9.5.226 — Trusted signature card rendering endpoint

Added a private server-side `render-signature-card` Edge Function protected by a dedicated renderer secret. It composes the 5:7 portrait card, fetches only the selected approved Rewario SVG artwork from the configured HTTPS site origin, validates and embeds that artwork as a data URI, and returns a self-contained no-store SVG. Optional recipient portraits are obtained only through the separate audited portrait-access endpoint with its own secret; caller-supplied portrait URLs and storage paths are not accepted. The recipient envelope reveal remains unchanged and mandatory: the actual card must emerge from inside the envelope before the full-size reading view. Required server secrets and deployment boundaries are documented in [Stage 9.5.226](docs/STAGE-9.5.226-TRUSTED-SIGNATURE-CARD-RENDERER.md). This is code-only; no Edge Function deployment, secret provisioning, migration or printer dispatch was performed.


## Stage 9.5.229 — Sender Physical Card Proof Review

Added a sender-facing private proof review flow for paid physical-card Surprises. The sender can open a short-lived private proof preview, approve the exact latest immutable revision digest, or request a revision with a reason. Sender ownership, payment state, latest revision and digest are checked server-side and the decision is recorded transactionally with an append-only event. Sender approval remains separate from internal production approval; no job is queued or dispatched. See `docs/STAGE-9.5.229-SENDER-PHYSICAL-CARD-PROOF-REVIEW.md`. Migration 099 and the Edge Function remain code-only until the controlled migration release.

## Stage 9.5.230 — Internal Production Approval and Print Release Gates

Recorded the next production gate: independent internal review must verify the same sender-approved digest, specification readiness, stock availability and paid-order state. Sender approval alone never authorises printing. See `docs/STAGE-9.5.230-INTERNAL-PRODUCTION-APPROVAL-AND-PRINT-RELEASE-GATES.md`.


## Stage 9.5.230 — Internal Production Approval

Added independent production review after sender proof approval. The database rechecks dedicated staff permission, paid order and sender ownership, sender approval of the exact latest proof digest, non-paused print stock and production-ready matching specification. Sender cannot approve their own job. Approval is separately audited and moves the job to `approved` only; no queue or printer dispatch is enabled. See `docs/STAGE-9.5.230-INTERNAL-PRODUCTION-APPROVAL-AND-PRINT-RELEASE-GATES.md`. Migration 100 and the Edge Function remain code-only pending controlled deployment.


## Stage 9.5.231 — Canonical Signature Artwork Preflight

Added a source-artwork QA gate for the canonical front, inside and back card faces. It enforces the exact 600 × 840 (5:7) portrait artboard, rejects active or unapproved external SVG resources, reports the trusted back-logo dependency, and generates deterministic artwork digests. A pass remains review-only; it does not create print-ready PDF/CMYK output or authorise production release. The actual card-emergence reveal sequence is unchanged. See [Stage 9.5.231](docs/STAGE-9.5.231-CANONICAL-SIGNATURE-ARTWORK-PREFLIGHT.md).


## Stage 9.5.232 — Production PDF Export Validation

Added a secret-protected trusted-converter callback and private production PDF registry. Registration requires a three-face front/inside/back PDF attestation with CMYK output, a named SHA-256 ICC profile, output intent, embedded fonts, vector artwork, 300 DPI, 3 mm bleed, exact configured trim dimensions and source-artwork digests. The PDF byte digest is checked and the artifact is bound transactionally to the exact latest sender-approved and internally approved revision. The file remains private; no printer queue or dispatch is enabled. Migration 101 and the callback remain code-only pending controlled deployment. See [Stage 9.5.232](docs/STAGE-9.5.232-PRODUCTION-PDF-EXPORT-VALIDATION.md).


## Stage 9.5.233 — Private Production Artifact Inspection and Staff Access Audit

Added read-only staff inspection of private physical-card production PDF metadata. The endpoint verifies the authenticated staff account and a dedicated permission; the database independently rechecks access and records each inspection. Storage paths, converter attestations, signed URLs and PDF bytes are never exposed. No download or printer dispatch is enabled. See `docs/STAGE-9.5.233-PRODUCTION-ARTIFACT-INSPECTION-AND-STAFF-ACCESS-AUDIT.md`.


## Stage 9.5.234 — Production PDF Byte Integrity Verification and Quarantine

Added a staff-authorised integrity check that re-downloads the exact private production PDF and computes SHA-256 over its actual bytes. The database compares the digest to the immutable registered value, appends an audit event and permanently quarantines mismatches pending a separate investigation/release process. No file bytes, signed URL or storage path are returned; printing remains disabled. Migration 103 and its Edge Function are code-only. See `docs/STAGE-9.5.234-PRODUCTION-PDF-BYTE-INTEGRITY-AND-QUARANTINE.md`.


## Stage 9.5.235 — Transactional pre-print eligibility gate

Added a staff-only final pre-print eligibility check. The database transaction rechecks paid-order status, physical-card inclusion, the exact latest proof revision, sender approval, independent internal approval, production-ready specification, active/unpaused stock and the registered PDF's verified non-quarantined byte digest. Every successful check is recorded in a private append-only audit ledger. A pass is an eligibility snapshot only: it does not authorise file transfer, create a printer queue or dispatch a job. Actual printer integration remains blocked until an authenticated provider transfer, idempotent dispatch/reconciliation and acknowledgement workflow are implemented and audited. Migration 104 and the Edge Function remain code-only; hosted Supabase and printer services are untouched. See [Stage 9.5.235](docs/STAGE-9.5.235-TRANSACTIONAL-PREPRINT-ELIGIBILITY-GATE.md).


## Stage 9.5.236 — SEO metadata and public-domain indexing boundary

Added consistent Open Graph and Twitter summary metadata, retained Nigeria-first PWA locale and page-level noindex safeguards, and expanded crawler exclusions for private customer, admin, supplier and merchant portals. The obsolete one-byte sitemap placeholder was removed. A canonical URL, `og:url` and sitemap are deliberately deferred because the linked Vercel project currently protects its Vercel-hosted domains with SSO and has no public custom domain. Publishing those URLs before a public domain is configured would be misleading. See [Stage 9.5.236](docs/STAGE-9.5.236-SEO-METADATA-AND-PUBLIC-DOMAIN-INDEXING-BOUNDARY.md).


## Stage 9.5.237 — Former placeholder inventory regression guard

A fresh repository-tree audit confirmed that all 34 non-marker files from the earlier empty-file inventory now contain implementation source: seven stylesheets, fifteen frontend service modules and twelve Edge Function entrypoints. The obsolete one-byte sitemap marker was removed. A shared Deno regression test now guards those paths against empty-file regressions. This is a structural safeguard, not a declaration that every provider-backed or intentionally deferred feature is production-ready. Deferred features continue to return explicit unavailable responses until their contracts and providers are approved. See [Stage 9.5.237](docs/STAGE-9.5.237-FORMER-PLACEHOLDER-INVENTORY-REGRESSION-GUARD.md).


## Stage 9.5.238 — Rewario Credit overview and ledger reads

Connected the customer Rewario Credit page to authenticated, read-only overview and paginated ledger endpoints. The server derives account ownership from verified Supabase Auth, applies persistent per-user rate limits, restricts queries to the caller's general NGN account, and returns monetary BIGINT values as decimal strings without private ledger metadata. Existing migration 005 already provides the required RLS and service-role read boundary, so no migration was added. Top-ups remain disabled pending approved payment verification and reconciliation integration. See [Stage 9.5.238](docs/STAGE-9.5.238-REWARIO-CREDIT-OVERVIEW-AND-LEDGER-READS.md).


## Stage 9.5.239 — Permanent Rewario Rewards points and customer reads

Migration 105 enforces that Rewario Rewards points never expire: ledger expiry timestamps and expiration entries are prohibited, and earning rules/campaigns cannot configure point expiry. The migration stops for review rather than silently changing any existing expiry data. Added authenticated read-only balance and activity endpoints plus a customer Rewards page showing current points and lifetime totals. Points remain separate from naira and Rewario Credit; redemption remains disabled until fulfilment and reversal controls are ready. See [Stage 9.5.239](docs/STAGE-9.5.239-PERMANENT-REWARDS-POINTS-AND-CUSTOMER-READS.md).


## Latest architecture continuation — Stage 9.5.240

The existing Rewards catalogue from migration 017 now has an authenticated, rate-limited read-only customer endpoint and eligibility preview. Migration 106 removes direct client table access to protect private catalogue configuration. The endpoint exposes only public catalogue fields and keeps redemption disabled; no points or stock are reserved or spent. See `docs/STAGE-9.5.240-READ-ONLY-REWARDS-CATALOGUE.md`.


## Latest architecture continuation — Stage 9.5.241

Migration 107 adds service-role-only atomic Rewards points and finite-stock reservations, idempotent cancellation/refunds, and append-only redemption events. Customer redemption remains disabled until fulfilment and reconciliation are ready. See `docs/STAGE-9.5.241-ATOMIC-REWARDS-RESERVATIONS-AND-CANCELLATION.md`.


## Stage 9.5.242 — Rewards fulfilment lifecycle and recovery

Migration 108 adds a provider-neutral Rewards fulfilment outbox with fenced five-minute worker leases, bounded retries, idempotent confirmation and append-only lifecycle events. Confirmed fulfilment consumes the reserved stock. Failed or ambiguous provider outcomes enter manual review and are never automatically refunded; staff can retry or cancel through the existing atomic points-refund and stock-release procedure. Customer redemption remains disabled, and no fulfilment provider or worker is activated. See [Stage 9.5.242](docs/STAGE-9.5.242-REWARDS-FULFILMENT-LIFECYCLE.md).
