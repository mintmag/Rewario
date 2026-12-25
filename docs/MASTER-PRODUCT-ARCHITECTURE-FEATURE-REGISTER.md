# Rewario Master Product Architecture & Feature Preservation Register

**Status:** Binding product/architecture register for continued development  
**Scope:** Rewario only  
**Product posture:** Nigeria-first, mobile-first PWA, with a future native-app path  
**Purpose:** Preserve every approved product, feature, user journey, design requirement, separation of concerns, security rule and deferred capability across staged implementation.

This register is additive to the existing migrations, Edge Functions, UI and stage documents. It is not permission to activate production services. A feature listed as planned or deferred remains part of the product roadmap; it must not be treated as cancelled merely because it is not in the current release.

## 1. Non-negotiable product boundaries

1. **Rewario Gifts and Rewario Surprises are separate services.** Neither replaces, absorbs or silently changes the other.
2. **Rewario Gifts is value-first.** A sender may send Rewario Credit without selecting a product or redemption item. The recipient independently chooses eligible redemptions.
3. **Rewario Surprises is physical fulfilment.** A printed physical greeting card may be the complete gift, without a product. Product-plus-card and product-only options remain separate order types for later enablement.
4. **Gift Concierge is optional advice.** It may compare digital Gifts with physical Surprises and suggest suitable choices, but the sender decides. It must never become a mandatory gate.
5. Shared capabilities (message creation, media, identity, notifications, support, rewards, admin and audit) must be reusable without collapsing the distinct service workflows.
6. No cryptocurrency, coin, token, wallet tokenisation or token-based rewards in the current Rewario product. Rewario Credit, Rewario Points and any future separately approved financial product must never be conflated.

## 1.1 Shared media storage and lifecycle (binding)

- Voice and video are recorded or selected directly on the sender's device and attached without a download-and-reupload step.
- Actual media binaries are stored in private object storage, never as PostgreSQL blobs. PostgreSQL stores metadata, ownership, consent, attachment and storage references only.
- Playback is inline in the recipient experience after the appropriate gift reveal authorisation; access URLs are short-lived and private.
- Incomplete uploads receive an expiry. Cleanup may remove only expired, unattached incomplete uploads; it must not delete active attachments or media still required for a gift obligation.
- Completed-media retention must be explicitly governed by approved lifecycle, support, dispute and legal-hold rules before automatic deletion is enabled.

## 2. Rewario Gifts — complete digital value-gifting journey

### 2.1 Sender journey
- Authenticated sender creates a digital gift and chooses its value in NGN.
- Sender can send value only; no item/product selection is required.
- Sender personalises the gift with a heartfelt message, with optional AI-assisted composition and editing.
- Sender selects the digital envelope appearance and the inner gift-card design independently where the design system offers separate choices.
- Sender may optionally address the gift to a recipient name.
- Sender identity presentation supports sender name, company name/logo, or anonymous gifting; these are presentation choices, not identity/security overrides.
- Sender can schedule a gift for a future delivery/reveal date where scheduling is enabled.
- Sender can review gift value, fees, recipient details, design, message, schedule and payment summary before checkout.
- Sender can view gift history, status milestones, remaining value, lifecycle timeline and support reference.
- Sender can refresh server-confirmed status; failed refreshes must not erase the last successfully loaded records.

### 2.2 Digital envelope — required design and interaction
The envelope is a real product experience, not merely a decorative icon or a flat card image.
- Provide a dedicated digital-envelope design catalogue, with distinct themes/occasions and responsive presentation.
- The envelope exterior, flap, seal and inner card are distinct visual layers/assets.
- Opening experience should support a polished envelope-opening animation: invitation/open affordance, flap opening, card reveal and transition to the inner card.
- Respect reduced-motion preferences and provide an accessible non-animated path.
- Envelope appearance must remain distinct from the app icon, primary logo and physical packaging artwork.
- The recipient must enter the sender-shared reveal PIN before the protected card/message/value is unveiled. Do not expose the protected content through page source, preloaded client state, image URLs, metadata or unauthorised API responses.
- The PIN is a reveal credential only; it is not the redemption secret.
- Do not put reveal PINs or redemption secrets in QR codes, notification URLs, analytics, logs, support references or ordinary browser storage.

### 2.3 Inner digital gift card and reveal
- Support an independently selectable inner card design catalogue, including personal, birthday, romantic, anniversary, seasonal/holiday, congratulations/achievement, appreciation, corporate and other configurable occasions.
- Card content supports recipient display name (optional), sender display name (optional), company identity/logo (optional), anonymous sender presentation and the sender's heartfelt message.
- Reveal view displays the actual gift card and message, then the available gift value after successful PIN verification.
- The digital envelope design and inner card design are separate choices; neither should be hard-coded as the other.
- The card should render well on small Android screens and desktop, and be shareable only through safe recipient invitation links that do not contain secrets.

### 2.4 Redemption and Rewario Credit
- After reveal, recipient uses a separate redemption secret to authorise redemption.
- Recipient can redeem without creating a Rewario account. Guest redemption does not earn loyalty points.
- Signed-in recipients may receive points for eligible activities according to configured reward rules.
- Recipient independently selects from eligible redemption options: vouchers, airtime, data and other supported value redemptions/partner offers.
- Support split redemption: one gift balance can be divided across multiple choices/transactions, with remaining balance visible and correctly maintained.
- Never force the sender to preselect the redemption item.
- Server-side ledger and eligibility checks are authoritative. No client-supplied balance, amount, merchant approval or fulfilment claim is trusted.
- Redemption is idempotent and atomic; value is debited only after trusted fulfilment confirmation, with retry/recovery paths and a complete audit trail.
- Partner redemption supports merchant reference/manual input and verification, recipient call verification where authorised, and QR-assisted merchant verification. QR must not encode reveal PIN or redemption secret.
- Merchant/partner validation, redemption status, partial/full redemption, expiry/refund/cancellation policy and support history must be auditable.

### 2.5 Recipient notifications and lifecycle
- Notification channels include SMS, WhatsApp and email, with phone number for SMS distinct from WhatsApp contact.
- Messages must never contain reveal PINs or redemption secrets.
- Track sent/delivered/opened/revealed/redeemed and relevant failure/expiry/refund/cancellation milestones where supported.
- Sender and recipient notification preferences, consent, delivery status and retry handling must be explicit.
- Voice-call escalation is a separately controlled future capability: only with consent/authorisation, local calling-hour restrictions, attempt limits, opt-out/DND handling and budget controls.

## 3. Rewario Surprises — physical gifting service

### 3.1 Supported order types and product boundary
- **Card-only:** a personalised physical card is the complete gift. This is the first supported order type and must not require a physical product.
- **Product-plus-card:** future order type, enabled only after sourcing, pricing, procurement, packaging and fulfilment are complete.
- **Product-only/custom surprise:** future order type, enabled only after its own complete rules and fulfilment are implemented.
- Physical Surprises must remain separate from digital Rewario Gifts and Rewario Credit.

### 3.2 Physical card design studio
- Provide a physical-card design catalogue separate from digital envelope and digital gift-card catalogues.
- Support occasion/theme designs, front/inside/back layout, typography, colour, personalisation and print-ready composition.
- Support sender message and optional sender/recipient display names and company identity where selected.
- Preserve the sender's chosen design and content in an immutable order-time snapshot so later catalogue edits do not alter an existing order.
- Include preview/proof and approval/revision workflow before print production where applicable.
- Keep print specifications, stock/finish, size, sides, print method, copy count, setup and additional-copy costs as explicit configurable options; do not invent or silently assume prices.
- Offer sender-selectable Standard, Large, Giant and Mega-Giant tiers, each backed by actual configured millimetre dimensions and an active print specification.
- A print option must be explicitly customer-selectable before appearing in the catalogue; existing and newly created options default to hidden until production capability is confirmed.
- The customer-safe catalogue API must not expose internal base costs, setup fees, supplier information or production notes. Final retail price is resolved only by the trusted quote workflow after all selections and destination are known.


### 3.2.1 Physical card collection and selectable sizes
- The physical card collection must carry the same Rewario gift-card brand identity used across Rewario Gifts; it is not a separate greeting-card brand.
- Offer a curated, expandable collection of occasion-led designs, including birthday, romantic/anniversary, appreciation, congratulations, wedding, inspirational/heartfelt, corporate and seasonal themes.
- The sender must be able to choose a physical size tier: **Standard**, **Large**, **Giant** or **Mega-Giant**. These are customer-facing labels; actual dimensions are configured per active print specification and must be confirmed by print operations before publication.
- A card design and print-size option are separate choices. The catalogue must explicitly declare supported size/finish/stock combinations; do not assume every design can be produced at every size.
- Show a responsive preview, selected size label and actual configured dimensions before checkout. Device preview is proportional, not a promise of on-screen physical scale.
- Mega-Giant formats require confirmed print capability, compatible protective packaging and delivery handling/cost configuration before becoming selectable.
- Preserve immutable design/version, personalisation and print-option snapshots on the order. A later catalogue edit must not alter an existing order.
- Never silently substitute, reduce, fold, trim or downgrade a selected format. If unavailable, request a new customer choice and re-quote.
- Physical envelope, seal, protective packaging and outer delivery packaging remain separate production choices. Digital envelope artwork/animation is not a physical print specification.
- See docs/STAGE-9.5.87-PHYSICAL-CARD-COLLECTION-AND-SIZE-SELECTION.md for the binding sender journey, data boundaries, production requirements and acceptance criteria.

### 3.2.2 Customer-safe catalogue delivery
- Browse published designs that explicitly support the physical_surprise context; digital-only designs must never appear as printable cards.
- Return only active NG/NGN print options linked to active specifications, and only when the customer-publication gate is enabled.
- Include actual configured dimensions, orientation, stock, finish, sides, fold, bleed and safe-margin details so senders can compare physical formats accurately.
- Do not expose internal printing or packaging cost columns through direct table access; the public catalogue is a narrow server-side projection. A quote is still required before checkout.
- Do not publish fabricated sample cards, prices or production dimensions. An empty catalogue is a valid safe state until approved artwork and production options are configured.

### 3.3 Physical envelope, packaging and presentation
- Physical envelope design is a first-class design/fulfilment requirement, distinct from the digital envelope animation.
- Support physical envelope/presentation choices compatible with the selected card and order type.
- Rewario-branded envelope and packaging/presentation must be supported; any plain, partner or custom packaging choices must follow configured catalogue and brand rules.
- Card, envelope, seal, protective packaging and outer delivery packaging are distinct components; do not treat a decorative digital envelope asset as physical packaging.
- Packaging options must explicitly declare whether they support card-only orders, product orders, fragile products and premium presentation.
- Persist exact selected option IDs and immutable design/packaging snapshots on the order.
- Printing, assembly, quality checks, packaging and dispatch must have traceable jobs, statuses, revisions and audit events.
- Optional future audio/voice-chip card capability remains a distinct production feature and must not be implied as currently available.

### 3.4 Recipient details, delivery and privacy
- Collect recipient name, international phone number, delivery state/city/address and required delivery details; optional email/WhatsApp, area, landmark, instructions and preferred delivery date as contractually defined.
- SMS phone and WhatsApp contact remain distinct fields.
- Preserve-surprise and sender-identity reveal choices must be explicit.
- Default to no advance recipient call. Discreet availability or delivery-coordination calls require explicit authorisation and must not reveal the surprise prematurely.
- Delivery coverage must resolve against configured active zones and options; never infer coverage from a state/city string alone.
- Quote and persist configured delivery/service charges in NGN kobo, with line-item provenance and validity.
- Support dispatch, tracking, delivery attempts, recipient confirmation where configured, proof of delivery, exception handling, rescheduling and support history.
- Service/delivery fees must be visible before payment. No production contact, printing, dispatch or delivery may begin from an unpaid draft.

## 4. Shared gifting capabilities

### 4.1 AI Message Studio
A shared capability available across Rewario Gifts, Rewario Surprises and other approved gifting journeys.
- Generate romantic, heartfelt, emotional, powerful, celebratory, appreciative, corporate and occasion-appropriate messages.
- Let the user edit, regenerate and personalise the generated message.
- Always allow a fully user-written message without AI.
- AI assistance is optional; never overwrite user text without consent.

### 4.2 Media Studio
- Support direct in-browser voice recording, video recording and selection of existing audio/video files from the sender's device. Do not require a customer to download a recording before attaching it to a gift.
- A sender can preview a recording, remove it, and attach it directly to a saved gift. The same reusable capability must extend to Rewario Surprises and approved corporate gifting journeys.
- Actual audio/video binaries belong in private object storage, never in PostgreSQL bytea columns, JSON records or other database blobs. PostgreSQL stores only metadata, ownership, consent, storage references, upload-session state, attachment relationships, lifecycle state and audit information.
- Use short-lived, authenticated upload authorisation; upload directly to private object storage; verify the completed object and attach it server-side. Never expose service-role credentials or public object paths.
- Recipient playback must happen inside the Rewario gift experience after the relevant reveal/access checks. Do not require a download just to listen or watch. Use short-lived playback authorisation and do not expose raw storage paths.
- Enforce per-type file limits, MIME allowlists, consent, moderation/security checks, private access, expiry, deletion and orphan cleanup. Keep storage retention configurable and disclose customer-relevant retention terms clearly.
- Voice/video are separate from the optional physical audio-chip production feature.

### 4.3 Gift Concierge
- Optional advisory experience that uses sender-provided context to suggest suitable gift approaches.
- May explain whether digital value gifting (Gifts) or a physical delivered card/surprise (Surprises) better matches the sender's stated intent.
- The sender makes the final decision. Concierge must not select, purchase or send without explicit user action.

## 5. Additional product lines and growth capabilities

These remain part of the architecture roadmap and must retain separate bounded contexts:
- **Gift This:** contextual gifting from a product/purchase or eligible marketplace context; sender chooses whether and how to gift.
- **Gift Circles:** collaborative contributions and group gifting, including defined contribution, ownership, target and payout/redemption rules.
- **Corporate gifting:** company identity, bulk workflows, recipient lists, approval controls, budgets, reporting and corporate administration.
- **Marketplace:** catalogue and supplier/merchant offers. Suppliers/shops and merchant partners are distinct relationship types and workflows.
- **Merchant Portal:** merchant onboarding, offer/configuration, reference verification, QR/manual redemption, transaction history, settlement/reconciliation and scoped access.
- **Partner Services:** reserve separate integration boundaries for airline-ticket gifting and Bolt/inDrive transport-fare gifting. These are not marketplace products or physical Surprises by default.
- **Rewards:** Rewario Points and configured loyalty rules are separate from monetary Rewario Credit and gift-value ledgers. Points do not erode gift value and are not cryptocurrency.
- **Future expansion:** new cities, states and countries must use location-aware configuration and scoped operations rather than hard-coded assumptions.

## 6. Admin, operations and support architecture

- One initial Super Admin.
- Super Admin may delegate limited, scoped administrative permissions; e.g. city/state administration without granting global authority.
- No staff self-promotion to Super Admin and no second Super Admin by ordinary delegated action.
- State/country-level configuration includes customer-service WhatsApp number and other support channels.
- Admin surfaces are separate from customer-facing pages and have server-enforced RBAC, audit logs and least-privilege access.
- Admin can manage catalogue/design assets, announcements, marketplace items, pricing configuration, delivery zones, service availability, customer support and operational records according to permission.
- Admin pricing/configuration changes are versioned and must not mutate already-issued quote/order snapshots.
- Customer service references must never be treated as credentials. Staff must never request reveal PINs or redemption secrets.
- Operational dashboards should distinguish pending payment, paid, print, packaging, dispatch, delivery, redemption, exception, refund and cancellation states.

## 7. Platform, security, payments and engineering constraints

- Nigeria-first, NGN currency and integer kobo for all monetary calculations.
- Mobile-first PWA now, architecture should preserve a future native mobile-app path.
- Supabase Auth, Postgres, RLS and Edge Functions are the backend foundation.
- Verify user identity server-side; client-supplied user IDs, roles, prices, balances, statuses and provider callbacks are not authoritative.
- Separate customer, merchant, partner, staff and admin access boundaries.
- Apply idempotency, rate limiting, audit logging, atomic ledger/order operations, immutable financial snapshots and safe retry/recovery.
- Keep private customer/admin data network-only; do not cache sensitive records offline.
- Payment provider plan: Paystack primary in Nigeria, Flutterwave secondary. Never silently fail over between providers; provider choice and transaction state must be explicit and auditable.
- Provider webhook signature verification and server-side payment verification are authoritative. Browser redirects are not proof of payment.
- Notification provider activation, payment credentials, webhook registration, scheduled production jobs and outbound contact require controlled production setup.
- No secrets in browser code, repository files, logs or customer-facing URLs.
- No crypto/token/coin functionality in current scope.

## 8. Brand and visual system — preserve asset roles

- Official primary logo: integrated champagne-gold ribbon forming the letter **R**, paired with REWARIO wordmark. Not a generic R and not a separate bow beside a letter.
- Primary palette: Deep Wine Red `#48121F` with shadow burgundy `#300B16`; Champagne Gold `#D4AF68`; Emerald Green `#087A43`; Warm Ivory `#F6E8CF`; Midnight `#171114`.
- The primary logo, transparent/light logo variants, app icon and signature envelope seal all retain the integrated champagne-gold ribbon-R with emerald detail. Their compositions differ by use case; do not strip the emblem from the app icon or seal.
- Digital envelope artwork/animation, digital inner gift-card artwork, physical card artwork, physical envelope artwork, physical packaging and app icon are separate asset families with distinct purposes.
- Keep typography, spacing, animation, accessibility and responsive behavior consistent across customer, merchant and admin experiences without flattening the different service identities.

## 9. Explicitly deferred or excluded items

Deferred does not mean forgotten:
- Product-plus-card and product-only Surprises until sourcing, pricing, procurement and fulfilment are fully implemented.
- Voice-chip physical cards until production workflow and hardware capability exist.
- Airline-ticket, Bolt and inDrive gifting until their separate partner integrations are designed and approved.
- Gift Circles, Gift This, corporate gifting, full marketplace/merchant operations and expanded country support according to staged roadmap.
- Voice-call escalation until consent, DND, calling-hour, attempt, budget and provider controls exist.
- Native mobile apps after the PWA foundation.
- Any cryptocurrency, token or coin is excluded from the current product scope, not a pending implementation task.

## 10. Delivery sequencing and acceptance discipline

The architecture is delivered in dependency order, not by deleting future capabilities:
1. Foundation: auth, roles, shared UI/design system, database/RLS, audit, runtime configuration and PWA.
2. Digital Gifts core: gift draft/payment integrity, envelope and card catalogues/rendering, protected reveal, recipient redemption, sender lifecycle/history.
3. Surprises core: card-only contract/draft, physical card and envelope design selections, print/packaging selections, delivery zone/option validation, trusted pricing, quote persistence/acceptance, payment and fulfilment stages.
4. Shared capabilities: Message Studio, media, Concierge, notification orchestration and support controls.
5. Marketplace, merchant portal, rewards, Gift This, Gift Circles, corporate gifting and partner services in their own bounded contexts.
6. Native-app and geographic expansion after the PWA/service foundations are stable.

For every feature, track **not started / specified / in progress / implemented / tested / integrated / production-ready** separately. A database table, placeholder screen or isolated helper does not mean the user-facing feature is complete. Every stage must identify dependencies, tests, security controls, migration status, integration status and any production-only activation still outstanding.

## 11. Current implementation notes at register creation

- Existing repository stages include customer auth/profile/session, sender gift history/lifecycle, recipient PIN reveal and redemption flows, Surprises card-only order contract/draft API and a pure trusted pricing calculator.
- The Surprises pricing calculator exists, but active option selection, delivery-zone resolution, trusted rule configuration and quote persistence are subsequent work.
- The current card-only draft API does not yet implement physical envelope/card design selection, printing, packaging, delivery, payment or recipient contact.
- Digital envelope and physical envelope design experiences must be explicitly audited against the UI/assets before they are marked implemented. Do not infer completion from database columns or a static placeholder asset.
- The connected Supabase project has not been migrated/deployed as part of repository development. Do not apply live migrations, deploy, configure production secrets, activate providers, register webhooks, schedule production jobs or contact customers without separate explicit approval.


## 12. Search visibility, SEO and public discovery — foundational requirement

- Rewario must be engineered for strong organic discoverability across major search engines. Ranking positions cannot be guaranteed; implementation must maximise technical quality, relevance, usefulness, trust, authority, performance and measurable improvement.
- Maintain a distinct public, crawlable website surface for Rewario brand information, Gifts, Surprises, Concierge, verified public partner offers, help and original gifting guides.
- Public pages must return meaningful indexable HTML through server rendering, static generation or reliable pre-rendering appropriate to the existing stack. Core content and metadata must not depend entirely on client-side JavaScript execution.
- Provide unique titles/descriptions, canonical URLs, stable readable slugs, Open Graph metadata, semantic headings/links, valid status codes, redirect governance, XML sitemaps and a correct robots policy.
- Use accurate JSON-LD structured data only for visible and verifiable content. Never fabricate ratings, reviews, prices, availability, coverage, partnerships, awards or licences.
- Build Nigeria-first content from genuine customer search intent and useful answers. Location pages require verified service coverage and unique value; no doorway pages, keyword stuffing, thin duplicate pages, fabricated reviews or purchased/fabricated backlinks.
- Optimise mobile performance and Core Web Vitals (LCP, INP, CLS), responsive images, accessibility, semantic HTML and low-bandwidth Android experience. PWA installability is valuable but does not itself guarantee search ranking.
- Keep account, dashboard, admin, checkout, payment-session, private gift history, recipient reveal and other credential-protected pages out of public indexing. Authentication/RLS/private storage remain the actual security controls; robots.txt/noindex are not access controls.
- Never expose recipient details, secret-bearing references, reveal PINs, redemption secrets, payment/auth tokens or private content in page metadata, sitemaps, structured data, analytics or social previews.
- Establish Google Search Console and Bing Webmaster Tools, sitemap validation, privacy-conscious measurement, crawl/indexing monitoring and a continuous content/performance improvement cycle during controlled launch setup.
- SEO has its own delivery states: specified, audited, implemented, tested, integrated, measured and production-ready. A homepage meta tag, sitemap, manifest or Lighthouse score alone does not complete SEO.
- Detailed requirements and delivery sequence: docs/STAGE-9.5.77-SEARCH-VISIBILITY-AND-SEO-ARCHITECTURE.md.


## Stage 9.5.89 — Physical card catalogue governance

The admin physical-card catalogue manager provides a dedicated super-admin permission, explicit supplier-verified print-specification readiness, design publication controls and customer print-option visibility controls. Catalogue mutations and audit events are atomic. Customer visibility remains gated by active design, active NG/NGN print option and active production-ready specification. No production dimensions, supplier capability, sample art or prices are invented. See [Stage 9.5.89](STAGE-9.5.89-ADMIN-PHYSICAL-CARD-CATALOGUE-MANAGER.md).


## Brand identity clarification — signature emblem applications

The approved integrated champagne-gold ribbon-R emblem is part of the premium Rewario signature identity. It is appropriate for the mobile app icon and the envelope seal as well as the primary wordmark and physical-card stationery. The app icon uses the burgundy/gold framed emblem; the envelope seal uses the emblem embossed into a burgundy wax-style seal with gold rings. Do not replace these with plain/unlettered marks unless a future deliberate brand decision approves a specific alternate application.


## 18. Approved signature envelope and book-fold gift-card form

- The Rewario primary logo presentation uses a deep wine-red background coordinated with the signature envelope/seal palette, champagne-gold integrated ribbon-R monogram and emerald ribbon detail. Preserve transparent/light variants for appropriate contexts.
- The envelope exterior itself must visibly include the coordinated ribbon treatment; a decorative seal alone is insufficient. Ribbon, envelope flap, seal and inner card remain distinct visual layers.
- Rewario gift cards are landscape **book-fold cards** that are removed from the envelope while closed and opened like a small book. They are not flat invitation cards, postcards or single-panel greeting cards.
- The opened interior has two designed panels: left for the sender's dedication/message; right for the gift presentation and secure reveal/redeem guidance. The exterior cover, interior spread, back, centre fold/spine, envelope and seal are separate design surfaces.
- The same book-fold visual language applies to the digital reveal experience while retaining accessible reduced-motion and non-animated presentation paths.
- Physical production must use verified print specifications for dimensions, fold/score, bleed, safe margins, stock, finish and compatible envelope/packaging. Concept artwork must never be treated as a production-ready print file or used to invent dimensions/prices.


## 19. Everyday value services — core Rewario product line

Airtime, data and bill/value services are core Rewario services, not optional gifting add-ons and not displaced by Gifts or Surprises.

- Preserve the standalone customer journeys for mobile airtime top-up and mobile data bundle purchase across supported Nigerian networks.
- Preserve operator/network and product catalogue selection, recipient phone number validation, amount/bundle selection, price/fee disclosure, confirmation, payment, fulfilment, receipt and transaction history.
- Keep supported electricity, television subscription, internet and other approved bill/value categories as independently configurable service categories; do not imply a provider/category is live until its integration and commercial configuration are verified.
- Maintain a provider abstraction with a primary and approved backup provider where configured. Provider selection, routing, timeouts, retries, reconciliation and failover must be explicit, idempotent and auditable. Never duplicate a successful top-up because a client or provider timed out.
- Treat provider callbacks and transaction verification as authoritative; do not show success based only on a browser redirect or an unverified provider response.
- Use an atomic transaction state machine and durable fulfilment/reconciliation records. Distinguish pending, processing, successful, failed, reversed, refunded and unknown/needs-reconciliation states. An uncertain provider outcome must be reconciled before a retry can create another charge or fulfilment.
- Preserve NGN kobo arithmetic, transparent fees, clear pre-confirmation totals, safe payment handling and customer support references.
- Rewario Gifts redemption may route eligible value into airtime, data or other configured value services, but must use the gift ledger and redemption authorisation rules; ordinary customer top-ups use the normal VTU purchase flow. Do not conflate Rewario Credit, gift balances, rewards points and ordinary payment balances.
- Admin operations must support network/product availability, pricing/fees, provider health, limits, transaction lookup, controlled retry/reversal and reconciliation with strict role permissions and audit.
- These services remain visible in the master product roadmap and must receive their own integration, failure-recovery, security and operational test coverage.

## 20. Corporate card gifting and corporate design studio

Corporate gifting is an approved Rewario capability and must not be reduced to a company logo text field on a personal gift.

- Provide a corporate identity/profile for each verified organisation: legal/display name, approved logo assets, brand colour palette, approved sender identities, billing/contact settings and authorised administrators.
- Provide a corporate card design studio for both digital inner gift cards and physical book-fold cards. Digital envelope, inner card and physical print card remain separate design families.
- Let an authorised corporate user select or upload a company logo, company name, approved brand colours, campaign/event identity and message. Support layout-safe logo placement, contrast/accessibility checks, crop/fit preview and brand-preserving templates; uploaded logos must be validated and stored privately until approved.
- Support organisation-specific reusable templates and campaign variants, including employee appreciation, customer appreciation, milestones, onboarding, celebrations, seasonal campaigns and partner recognition.
- Preserve Rewario's premium brand identity while allowing controlled corporate co-branding. Corporate artwork must not replace or counterfeit the Rewario ribbon-R signature, payment/security instructions or required service disclosures.
- Support single-recipient and bulk gifting workflows with recipient import, field validation, duplicate detection, preview/sample send, approval before dispatch and per-recipient status tracking. Do not expose one recipient's details or gift credentials to another recipient.
- Add corporate budgets, spend limits, cost centres/campaign references, quote/fee summaries, payment authorisation, maker-checker approvals, role-scoped administrators and immutable activity/audit history.
- Support per-recipient gift values and eligible redemption rules while preserving the same protected reveal PIN, separate redemption secret, gift ledger, expiry/refund and notification rules used by individual Gifts.
- Provide corporate reporting for sent, delivered, opened, redeemed, remaining value, failed/returned/refunded and campaign-level spend, with privacy-aware export permissions.
- Corporate users must not receive Super Admin or unrestricted platform access. Organisation membership, roles, approvals, data isolation and access revocation are server-enforced.
- Corporate physical card production must use the same verified size/print/packaging/quote gates as other Surprises orders; no bulk print or delivery promise is made until capacity and pricing are confirmed.
- No corporate logo or campaign asset may be publicly displayed without explicit organisation approval and publication controls.

## 21. Customer service, case management and regional support

Customer service is a platform-wide operational capability and a first-class product requirement. It must cover everyday value services, payments, Rewario Gifts, Rewario Surprises, corporate gifting, marketplace/merchant issues and delivery fulfilment.

- Provide a public help centre with searchable, maintained FAQs, service explanations, safe troubleshooting steps, refund/dispute guidance and clear contact routes. Content must distinguish live services from coming-soon or unavailable services.
- Provide authenticated in-platform support case creation and case history. A customer can select a category and issue type, describe the problem, attach only approved evidence, and receive a unique non-secret case reference and status.
- Support transaction-linked cases for airtime/data, bill payments, payments, gifts, redemptions, marketplace orders and deliveries. Resolve the referenced transaction server-side from an authorised customer context; never trust a client-supplied user ID or expose another person's transaction.
- Capture only necessary case data. Never request or store full payment-card numbers, CVV, passwords, one-time passwords, gift reveal PINs or redemption secrets in support messages or attachments. Warn customers not to submit such secrets and redact sensitive data where feasible.
- Define case lifecycle states such as new, triaged, assigned, awaiting_customer, awaiting_provider, escalated, resolved and closed, with controlled transitions, timestamps, ownership and a complete append-only event/audit history. Reopening and duplicate/related case handling must be explicit.
- Provide staff queues, assignment, priority, category, internal notes, customer-visible replies, approved canned responses, attachments with malware/type/size controls, SLA timers, overdue alerts and supervisor escalation. Internal notes must never appear in customer views or exports.
- Establish clear support tiers: frontline support can investigate and communicate; specialist teams handle provider, payment, gift, corporate or delivery investigations; supervisors handle escalations. Financial adjustments, refunds, reversals, manual fulfilment and permission changes require separate narrowly scoped permissions, maker-checker approval where appropriate, and immutable audit records.
- Expose configured direct channels such as WhatsApp, email and telephone, plus in-platform messaging. Contact endpoints, hours, languages, service coverage, escalation contacts and regional ownership are controlled by authorised administrators. Do not display placeholder or unverified contact details as live support.
- Regional support records may be scoped by country, state or city and may define approved support channels and service hours. Regional administrators may manage only their assigned region and must not inherit Super Admin or unrestricted customer-data access.
- Build privacy-safe customer notifications for case receipt, status changes, requests for information, escalation and resolution. Notifications contain case references and safe summaries, never credentials or sensitive payment/gift secrets.
- Give staff only the minimum customer and transaction data required for the assigned case. Enforce server-side role and row-level access, tenant/region scoping, attachment access controls, session security and audit logging. Customer data must not be downloadable in bulk by default.
- Provide operational reporting for case volume, first response, resolution time, backlog, SLA breaches, reopen rate, category trends and provider-related incident clusters. Reports must be permission-scoped and minimise personal data.
- Add abuse controls: rate limits, spam/duplicate detection, safe attachment handling, staff action logging, account lockout/escalation pathways and procedures for suspected account compromise or fraud.
- Voice-call outreach to gift recipients is a separate consent-controlled notification capability, not a substitute for customer support. Respect consent, opt-out/DND, calling windows, attempt limits and provider availability.
- Acceptance requires customer and staff journeys, authorisation/RLS tests, transaction ownership tests, internal-note privacy tests, attachment controls, lifecycle transition tests, escalation/SLA tests, audit coverage and support-channel configuration tests.
- Support implementation states must be tracked separately: specified, schema/API, customer UI, staff workspace, integrated channels, tested and production-ready. A help link, WhatsApp URL or placeholder directory alone does not constitute a support system.


## 22. Merchant governance and verified retail partner network

- Maintain a Rewario-controlled retail merchant network separate from private supplier/procurement relationships.
- Merchant onboarding must capture verified legal identity, public display identity, due-diligence evidence, agreement status, authorised contacts, service coverage and accountable Rewario reviewer.
- Merchant verification, agreement execution, activation, suspension and termination must be explicit, server-authorised state transitions with immutable audit records and maker-checker approval for material changes.
- Store registration must validate the Nigerian state/city relationship, address, operating status, customer-visible contact fields and supported fulfilment modes. Store activation requires merchant verification and a signed, current agreement.
- Product listings must map to canonical Rewario products/variants, have validated retail price/currency, freshness timestamps, availability and gift eligibility. Publishing must require a verified merchant, active store, signed agreement and review approval.
- Customer marketplace responses may show only approved merchant display name, public store location/contact and fresh published retail listing data. Legal identity, private contact/documentation, supplier identity, procurement cost and internal SKU data remain restricted.
- Merchant onboarding, verification decisions, store/listing mutations, feed imports, inventory sync, settlement and merchant self-service require separate scoped roles, atomic APIs, audit events, idempotency and operational monitoring.
- Current delivery status: Stages 9.5.123–9.5.126 provide the admin governance register, idempotent onboarding, private evidence review and maker-checker verification decisions. Stage 9.5.126 passed the clean 64-migration bootstrap and maker-checker smoke test in CI run 50661966136. Stage 9.5.127 adds private agreement issuance, signed-copy intake, independent signature verification, expiry/termination and a separate merchant activation gate; the 65-migration bootstrap and agreement lifecycle smoke test passed in CI run 50664086598. Stage 9.5.128 adds audited store registration, store approval, retail listing creation and publication gates; the corrected 66-migration bootstrap, Stage 9.5.128 SQL smoke test and production release smoke contract passed in CI run 50674524275. Stage 9.5.129 adds secure merchant memberships, invitation acceptance and a read-only partner portal; its 67-migration CI verification is pending. Merchant self-service store/listing edits, catalogue import and live inventory sync remain outstanding.


## 23. Merchant onboarding, due diligence and verification case management

- Rewario staff may create a merchant onboarding record only through a server-authorised workflow. Creation atomically opens a private verification case and writes an append-only administrative audit event.
- Idempotency keys and canonical payload hashes prevent duplicate merchant records after retries and reject key reuse with changed payloads.
- Merchant verification evidence is private, typed, integrity-checked metadata linked to a private storage object. Evidence must never be exposed through customer catalogue endpoints or public storage buckets.
- Merchant states are deliberately independent: verification status, agreement status and merchant account status. A pending onboarding case is not proof of verification, a signed agreement or operational activation.
- Verification decisions require evidence review, explicit reason codes, authorised reviewers, audit snapshots and maker-checker controls for material approvals. Agreement execution and merchant activation are separate gates.
- Current delivery status: Stage 9.5.124 creates pending merchant records and verification cases atomically. Stage 9.5.125 adds private evidence upload/review; Stage 9.5.126 enables checker-approved verification decisions; Stage 9.5.127 adds private agreement lifecycle and explicit activation gates (CI passed in run 50664086598). Stage 9.5.128 adds store registration and listing governance; CI verification is pending. Merchant self-service, catalogue import and live inventory sync remain outstanding.


## 24. Merchant portal identities, team access and self-service boundaries

- Merchant portal access is a separate tenant identity from Rewario customer accounts and Rewario staff roles. Every merchant user must accept an invitation addressed to their own email-verified Rewario account.
- The initial merchant owner is invited by authorised Rewario staff only after the merchant is active, verified and has a signed agreement. Merchant owners and administrators can invite subordinate team roles within their authority; merchant users cannot self-assign owner status or publish their own listings.
- Invitations use cryptographically random single-use tokens, SHA-256 hash storage, exact verified-email matching, a 72-hour expiry, revocation and safe same-account replay. Raw tokens are displayed once and are never stored or logged.
- Merchant membership and activity tables are private, RLS-enabled, and inaccessible to browser roles. Atomic server-side RPCs enforce role assignment, tenant boundaries and immutable activity records.
- The partner portal shows only the signed-in user's merchant memberships, that merchant's stores/listings and permitted team records. Supplier/procurement data and other merchant tenants remain isolated.
- Current delivery status: Stage 9.5.129 provides initial owner invitations, merchant membership roles, invitation acceptance/revocation, immutable activity events and a read-only portal dashboard. Automated email/WhatsApp invitation delivery, member role changes, ownership transfer, merchant self-service store/listing edits, catalogue feed import and live inventory sync remain outstanding. Stage 9.5.129 passed the 67-migration bootstrap and tenant/invitation SQL smoke tests in CI run 50676465195; shared Edge/JavaScript checks passed in run 50676724161. Stage 9.5.130 adds tenant-scoped merchant store/listing create and edit submissions; the 68-migration bootstrap, SQL smoke test and production release smoke contract passed in CI run 50678272797; shared Edge/JavaScript checks passed in run 50678277664.


## 25. Merchant self-service store and retail listing submissions

- Merchant owners/admins can submit and update store locations and product listings. Store managers can manage store records; catalog managers can manage retail listings; viewers remain read-only.
- Merchant writes are always proposals, not approvals. New stores remain pending, store edits return to review, and new/updated product listings remain under_review. Only Rewario staff can activate stores and publish listings.
- Store and listing submissions are tenant-scoped to the authenticated user's active merchant membership. Merchant IDs are derived server-side. Product references must point to published Rewario Marketplace products, and listing stores must belong to the same merchant.
- Create operations use idempotency keys and payload hashes; updates use optimistic concurrency timestamps. Every change appends an immutable merchant activity event. Direct browser and service-role table writes remain revoked.
- Retail prices are NGN minor units. Availability, delivery/collection fulfilment and gift eligibility are allow-listed. Gift redemption is permitted only for a canonical product marked gift-eligible.
- Current delivery status: Stage 9.5.130 adds merchant store and listing create/edit forms and server-side submission RPCs. Rewario review/publication remains separate. CSV/feed imports, scheduled catalogue sync, live POS inventory, product variants, order checkout and settlement remain outstanding. Stage 9.5.130 passed the 68-migration bootstrap and merchant self-service SQL smoke test in CI run 50678272797. Stage 9.5.131 adds private supplier onboarding and governance; its 69-migration verification is pending.


## 26. Private supplier onboarding and governance

- Supplier procurement identities remain private and separate from customer-facing merchant accounts. A supplier does not automatically receive a public store, customer redemption role or public marketplace identity.
- Rewario Super Admin can create a prospective supplier record and private verification case. The record starts pending, unverified and not contracted; creation does not activate supplier access or product offers.
- Supplier governance register projections omit tax identifiers, registration numbers, business contacts, private addresses, internal notes, commission terms and procurement costs.
- Supplier onboarding and verification case creation are atomic and idempotent. Central administrative audit events and append-only supplier activity events are recorded.
- Supplier, supplier-member, supplier-offer, supplier-submission and supplier-price-history tables remain RLS-enabled and are not directly writable through browser roles or service-role table grants. Future supplier mutations must use tenant-checked atomic RPCs.
- Current delivery status: Stage 9.5.131 provides prospective supplier onboarding and a private admin governance register. Stage 9.5.134 adds a private supplier evidence bucket, idempotent server-managed upload sessions, bounded file/signature/hash validation, short-lived signed downloads, independent evidence review, immutable supplier activity events, central admin audit records and the first supplier evidence workspace. Evidence acceptance does not verify or activate a supplier. The corrected 70-migration clean bootstrap and supplier evidence SQL smoke test passed in CI run `50749892258`. Stage 9.5.135 adds independent supplier verification decision proposals and checker approval, with evidence prerequisites, maker/case-opener self-approval prevention, idempotency, audit and a separate agreement/activation state. The 71-migration bootstrap exposed an ambiguous case lookup in the checker RPC; that SQL reference is corrected and a rerun is pending. Stage 9.5.136 adds private supplier agreement issuance, signed-copy intake, independent signature verification, expiry/termination and separately gated supplier activation through a dedicated admin API and workspace. Its 72-migration bootstrap and SQL smoke test are awaiting CI. Stage 9.5.137 adds private supplier invitations, verified-email acceptance, one initial owner, scoped supplier team roles/capabilities, tenant-safe supplier portal access, invitation revocation, immutable supplier activity events and administration/portal interfaces. The 73-migration bootstrap and supplier membership smoke test plus Edge Function/browser checks are pending CI. Supplier offers, procurement approvals, purchase orders, goods receiving, disputes, supplier product submissions, CSV/XLSX import, website/feed import and live catalogue synchronisation remain subsequent stages.


## Code-first delivery sequence and partner-presentation readiness

The approved implementation order is now code-first: complete the application folders, pages, reusable components, customer/admin/partner portal journeys, API contracts and disabled integration adapters before expanding the migration programme or activating external providers. Payment gateways, airtime/data and bill-payment providers, SMS/WhatsApp/email, voice calling and logistics APIs remain explicit placeholders until partner approval and separately authorised integration. Existing migrations remain in place; new schema work is deferred until the application code is substantially complete and a consolidated data/API contract can be reconciled. See **docs/IMPLEMENTATION-SEQUENCE-CODE-FIRST-PARTNER-READY.md** for the binding phase order, completion criteria, safety boundaries and immediate next work.


## 27. Digital Gifts composer: local voice/video capture and payment approval gate

- Stage 9.5.140 adds optional browser-native voice and video recording controls to the digital Gifts composer. Microphone/camera permission is requested only after an explicit Start action; users can stop, preview, discard or download the recording locally.
- Recording capture is local-only at this stage. No recording is uploaded, attached to a gift, transmitted to a third party or silently retained after the page is left. Secure private storage, upload authorisation, recipient consent, retention/deletion policy and media safety controls remain integration-phase requirements.
- The customer Gifts composer now saves an unfunded gift draft without initiating Paystack, Flutterwave or any payment-provider request. It clearly states that payment, delivery, activation and redemption are unavailable until partner approval, secure configuration and testing are complete.
- Provider registry entries remain disabled and awaiting approval. This UI change does not alter payment Edge Functions, provider credentials, production services or migration state.
- CI run 50824778218 successfully applied all 73 migrations and passed the Stage 9.5.137 supplier-membership smoke test, but its final read-only post-deploy smoke assertion failed because the migration count assertion still expected 72. The assertion is corrected to 73 in this stage; a fresh CI run must verify the correction.


## 28. Customer bill-payment journey

- Stage 9.5.141 adds a dedicated customer-facing bill-payment preview for electricity, television subscriptions and internet subscriptions.
- The page provides category-aware meter/account-reference inputs, electricity prepaid/postpaid selection, package placeholders and amount validation.
- The preview is local-only. It does not validate a provider account, contact an external provider, collect money, settle a bill or display a false success state.
- Provider catalogue, service-area checks, account-name verification, pricing/fees, payment, fulfilment, receipts, reconciliation, reversal and support integration remain awaiting partner approval and later server-side implementation.
- Bill payments remain separate from airtime/data top-ups, Rewario Credit, gift redemption value and rewards points.


## 29. Bill-payment provider boundary and customer-code verification

- Stage 9.5.141 adds a provider-neutral bill-payment request validator for electricity, television and internet services. It validates category-specific reference fields, electricity meter type, package identifiers and bounded NGN amounts.
- The bill adapter is server-only and fails closed while the bill provider registry remains disabled. No browser-to-biller API call is permitted.
- Shared CI now syntax-checks JavaScript under the customer folder and runs dedicated bill-adapter tests for valid input, invalid input and the disabled-provider boundary.
- The bill-payment preview is a user-interface contract, not a live biller integration. Provider selection, account verification, quote/fees, payment, fulfilment and reconciliation remain deferred until partner approval.


## 30. Shared Rewario Message Studio

- Stage 9.5.142 extracts the AI Message Studio interaction into one reusable browser module used by digital Gifts and physical Surprises. The same module is designed to be reused by Corporate gifting when that portal is implemented.
- The shared binder supports message generation and refinement through the existing authenticated message service, preserves the sender's ability to edit the result, and always permits user-written messages.
- A standalone customer Message Studio page provides occasion, tone, relationship, length and key-point controls, a writable message area and a copy action for reuse across gifting journeys.
- Voice/video capture remains local-only; secure media upload and attachment are not activated. AI generation remains subject to the disabled provider approval/configuration boundary.


## 31. Rewario Credit and Rewards customer account surfaces

- Added customer account pages for Rewario Credit and Rewario Rewards, with authenticated session guards and private-page indexing protections.
- Rewario Credit is presented separately from individual digital gift value. Rewards points are presented separately from both monetary credit and gift redemption value.
- The browser has no direct financial-table access. Wallet balance, wallet ledger, top-up, points balance, rewards history and redemption remain disabled until dedicated server-authorised customer APIs and payment/rewards integrations are ready.
- The Rewards policy surface records the approved no-automatic-decay principle. Any special campaign condition must be disclosed before earning, and every points movement must be ledger-recorded.
- The new service modules fail closed and never invent balances, points, transaction history or successful top-ups/redemptions.


## 32. Future Rewario Partner Services

- Stage 9.5.144 adds customer-facing landing and information pages for airline ticket gifting and ride-fare gifting through approved mobility partners such as Bolt or inDrive.
- These are distinct future partner services, not ordinary marketplace products or Rewario Credit balances.
- Pages disclose coming-soon status and planned controls for traveller identity, fare terms, recipient consent, trip limits, provider confirmation, privacy, cancellations, refunds and reconciliation.
- No airline or mobility provider is connected. No booking, ride request, fare purchase, payment or recipient contact is initiated.


## 33. Public-facing copy and customer experience standard

- Stage 9.5.145 introduces a mandatory public-copy standard: customer and recipient pages must describe the service and the customer's next action, not internal planning discussions or implementation details.
- Customer-visible wording has been revised across Digital Gifts, Physical Surprises, Message Studio, Rewario Credit, Rewards, Marketplace, Airtime & Data, Bill Payments, Travel & Ride Gifts, payment return and gift redemption.
- Removed customer-facing references to supplier identities and procurement, browser-tab memory, local capture internals, backend/API readiness, provider integration work, technical ledgers and internal service-planning language.
- Unavailable services are labelled plainly and actions that cannot complete a transaction are disabled. Technical failures should be logged internally and translated into useful customer messages.
- The editorial rule is documented in `docs/PUBLIC-FACING-COPY-STANDARD.md` and applies to future pages, emails, notifications, receipts and documents.


## 34. Distinct business relationships and The Rewario Network

- Stage 9.5.146 formalises four separate business relationship roles: **suppliers**, **redemption merchants**, **service partners** and **logistics partners**. A legal business may hold multiple approved roles, but each role retains separate due diligence, agreements, permissions, operational records and settlement/fulfilment rules.
- Suppliers provide products for Rewario's unified Marketplace and physical Surprise procurement. Supplier submissions, quotes, procurement costs, purchase orders, goods receiving, quality checks, disputes and supplier settlements remain private operational workflows.
- Redemption merchants accept and fulfil eligible digital gift redemptions through approved stores/locations. Merchant offers, locations, eligibility, verification, redemption and settlement remain distinct from supplier procurement.
- Service partners provide separately approved giftable services such as travel, mobility, accommodation, events and experiences. A coming-soon service page is not evidence of a live provider relationship or bookable service.
- Logistics partners provide contracted transportation and delivery. Courier-company and rider access is scoped to assigned delivery jobs, parcels, chain-of-custody events and proof of delivery.
- One company may be both supplier and merchant, or hold another approved combination. Multi-role status must not merge permissions or automatically confer access to another role.
- The sender's physical Marketplace purchase follows Rewario-controlled review, quote, payment, procurement approval, supplier fulfilment to Rewario/designated receiving point, goods receipt/quality checks, premium packaging and delivery. Direct supplier-to-recipient fulfilment is not the default.
- Digital gift redemption remains a separate flow: recipient chooses eligible value redemption, merchant verifies fulfilment, and Rewario settles under the merchant agreement.
- The homepage footer now reserves a **The Rewario Network** logo area with distinct categories for suppliers, redemption merchants, service partners and delivery partners. The area remains hidden while there are no approved public entries. Only active relationships with express permission for logo/name/link publication may appear; no prospect, pending company or unapproved logo is displayed.
- Detailed boundaries, customer journeys, role separation, public-display consent and acceptance requirements are in `docs/REWARIO-BUSINESS-RELATIONSHIP-MODEL-AND-NETWORK.md`.
- Implementation status: initial footer structure and permission-gated renderer are in place with an empty approved-logo list. A dynamic authorised directory and admin management controls are subsequent stages. No real company affiliation or provider availability is claimed.


## 35. Supplier product-offer workspace — initial UI contract

- Stage 9.5.147 adds a supplier-portal workspace section for future product offers to Rewario.
- The interface distinguishes offering an existing Rewario Marketplace product from suggesting a new product for review.
- The offer detail contract covers product/reference, variant/model, supplier SKU, NGN supply price, minimum order quantity, stock position, available quantity, expected supply time, offer validity and supply notes.
- Supplier commercial information remains inside the authenticated supplier workspace and authorised Rewario procurement operations. It is never part of the public Marketplace product projection.
- The fields are deliberately disabled and clearly marked as not yet open for this account. No offer is stored, submitted, approved or represented as received.
- Existing supplier product offer and product submission tables are present in the foundational catalogue schema, but the authorised tenant-scoped submission/list/review API and atomic mutation controls are not yet implemented. Those are required before enabling the form.
- No schema migration, direct browser database write, simulated submission, provider activation or production deployment was performed.


## 36. Supplier purchase-order visibility — Stage 9.5.148

- Added a JWT-protected, read-only supplier procurement endpoint.
- Every request verifies the signed-in user's active membership in the selected supplier tenant and verifies that the supplier is active, verified and covered by a signed agreement.
- The endpoint returns only purchase orders whose supplier_id matches that verified tenant.
- It returns order references, procurement status, currency and relevant lifecycle dates, plus line-level product snapshots, supplier SKU, quantities and agreed unit/line costs.
- It deliberately excludes internal metadata, supplier contact snapshots, delivery address snapshots, Rewario internal notes, customer identity and other supplier tenants.
- The supplier portal now renders the latest 50 purchase orders and line items with a manual refresh control.
- No supplier acknowledgement, confirmation, dispatch, invoice, claim or fulfilment mutation is enabled in this stage. Those require separate idempotent, audited server-side actions and explicit workflow rules.
- No schema migration, production migration, provider activation or deployment was performed.

## 37. Shared media lifecycle retry safety — Stage 9.5.151

- Hardened expired incomplete-upload cleanup so an upload-session update failure leaves the media asset eligible for a later retry.
- The worker finalises the upload session before marking the media asset deleted, and only counts an item as deleted after the asset-state update succeeds.
- Cleanup remains bounded, checks for active attachments, and refuses unexpected storage bucket/path values.
- The current upload and recipient playback endpoints are still Digital Gift-specific. Physical Surprise and corporate media require their own sender ownership, tenant membership, recipient verification and access-grant checks before accepting voice or video.
- The cleanup worker remains unscheduled and undeployed. No production media was deleted and no live migration or Edge Function deployment was performed.
- See `docs/STAGE-9.5.151-MEDIA-CLEANUP-RETRY-SAFETY.md`.

## 38. Physical Surprise and corporate gift media upload API — Stage 9.5.152

- Added the authenticated `upload-service-media` endpoint for sender-side audio/video attachments to Physical Surprise card-only order drafts and individual corporate gift batch items.
- Physical Surprise authorisation is bound to the signed-in sender and an unpaid card-only draft.
- Corporate authorisation verifies the batch item, draft batch, draft campaign, account consistency and active owner/business-admin/campaign-manager membership.
- Upload completion repeats the context authorisation checks, validates the uploaded object and attaches it through the shared media metadata model.
- Recording binaries remain in private object storage; PostgreSQL contains metadata and secure references only.
- Sender-facing recording controls and recipient playback/access grants are not yet connected for these two services. They remain unavailable until their respective customer and recipient journeys are implemented and tested.
- No schema migration, production deployment or provider activation was performed. See `docs/STAGE-9.5.152-SERVICE-MEDIA-UPLOADS.md`.


## 39. Recipient media access for physical and corporate gifts — Stage 9.5.153
- A recipient-facing playback endpoint now accepts only hashed, short-lived recipient grants for physical-surprise and corporate-gift contexts.
- Physical card media is available only after a paid card-only order is marked delivered.
- Corporate gift media is available only for sent/delivered/completed batch items and eligible recipient lifecycle states; cancelled or failed batches are denied.
- Finite grant use limits use an atomic compare-and-set update; playback links are private and expire after ten minutes.
- Grant issuance remains a separate trusted responsibility. The endpoint does not create recipient grants; physical-card QR/reveal and corporate recipient-verification flows must issue them only after verifying the intended recipient.
- Until those grant-issuing journeys are connected, this is a backend access capability, not a claim that recipient playback is live for these services.
- See `docs/STAGE-9.5.153-RECIPIENT-SERVICE-MEDIA-ACCESS.md`.


## 40. Recipient verification and service-media grants — Stage 9.5.154
- Physical Surprise recipient access is verified against the phone number already recorded on the paid, delivered card-only order. Corporate recipient access is verified against the phone recorded for the exact sent/delivered/completed batch item.
- Six-digit OTPs are delivered only through the configured active production SMS route; raw OTPs and recipient phone numbers are not stored in the verification table.
- Challenges expire after five minutes, allow at most five attempts, are single-use, and a new challenge invalidates older outstanding challenges for the same gift.
- Correct OTP verification is atomic. It rechecks current recipient contact and gift/campaign lifecycle state before issuing a 15-minute hashed playback grant, limited to 30 playback endpoint uses.
- Private object playback links remain short-lived and are issued only after the grant is checked.
- Production activation requires configured server-side secrets and an approved active production SMS route. No provider activation, live migration or deployment has occurred.
- Customer-facing recipient forms and inline player integration remain outstanding.
- See `docs/STAGE-9.5.154-RECIPIENT-PHONE-VERIFICATION-AND-MEDIA-GRANTS.md`.


## 41. Recipient service-media inline player — Stage 9.5.155
- Added a private recipient page for physical and corporate gift media. Recipients request a code, verify it and play voice/video inline without downloading the recording.
- The short-lived playback token is held only in page memory and cleared when the page is left; it is not placed in the URL or browser storage.
- Recipient routes are network-only in the service worker and the page is noindex/nofollow.
- The customer journey remains dependent on deployment/configuration of the verification and playback functions, migration, approved production SMS route and delivery of recipient-specific references. Production activation has not occurred.
- Remaining: include references in physical-card and corporate recipient communications; implement sender-side recording/attachment controls for these services.
- See `docs/STAGE-9.5.155-RECIPIENT-SERVICE-MEDIA-PLAYER.md`.


## 42. Physical Surprise voice/video attachment — Stage 9.5.156
- Physical card senders can record voice/video in-page or choose an existing device recording, preview it and attach it directly to their saved card-only order.
- The upload uses a short-lived private object-storage upload session. PostgreSQL stores metadata and attachment references only; no download-and-reupload is required.
- The upload endpoint rechecks that the authenticated sender owns an unpaid card-only draft. Sender can add or retry a recording while the draft remains editable.
- Corporate gifting recording controls remain outstanding until its sender campaign/batch editor is built.
- See `docs/STAGE-9.5.156-PHYSICAL-SURPRISE-MEDIA-ATTACHMENTS.md`.


## 43. Device passkey authentication — Stage 9.5.157
- Customers can register a passkey from Account Profile and use discoverable passkey sign-in from the login page on supported secure browsers.
- The device authenticator may prompt for fingerprint, face recognition, device PIN or a security key. Rewario does not receive or store biometric images or templates.
- Password sign-in remains available as a recovery method.
- Supabase Auth passkey support is experimental. The final stable Rewario domain and relying-party origin list must be confirmed before enabling the project-level feature; no project settings were changed in this stage.
- See `docs/STAGE-9.5.157-DEVICE-PASSKEY-AUTHENTICATION.md`.


## 44. Full folder and file completion programme — 21 December 2026
- The current implementation inventory records 19 one-byte non-marker files, 49 directory markers and 13 empty directories at its snapshot commit.
- These counts are an audit starting point only; non-empty files must also be checked for incomplete workflows, disabled controls, missing backend connections and placeholder responses.
- Active launch capabilities must be completed end-to-end. Gift Circle/Ajo remains deferred; external provider credentials and live routes remain disabled until approved.
- See `docs/IMPLEMENTATION-COMPLETION-INVENTORY-2026-12-21.md`.


## 45. Customer delivery, location and regional support foundations — Stage 9.5.158
- Customer delivery service reads only the signed-in sender's own Surprise orders, fulfilments, parcels and public tracking events under existing RLS policies.
- Location service reads active country/state/city records through public read policies.
- Regional support endpoint returns only explicitly public, active contacts under an active regional operating setting, with persistent rate limiting.
- Corporate workspace read service is account-owner/member scoped; campaign writes remain closed until maker-checker and budget controls are implemented.
- See `docs/STAGE-9.5.158-CUSTOMER-DELIVERY-LOCATION-AND-REGIONAL-SUPPORT.md`.


## 46. Corporate campaign draft creation — Stage 9.5.159
- Verified corporate account owners, business administrators and campaign managers can create idempotent campaign drafts through an authenticated Edge Function.
- Draft creation enforces verified account status, server-derived role, approved account-owned brand profiles, validated schedule and recipient count, persistent rate limits and audit logging.
- Drafts cannot be approved, funded, budget-reserved or sent through this endpoint. Bulk gifting remains a separate maker-checker and budget-controlled workflow.
- See `docs/STAGE-9.5.159-CORPORATE-CAMPAIGN-DRAFT-WORKFLOW.md`.


## 47. Deferred gifting and partner service contracts — Stage 9.5.160
- Travel and mobility request contracts validate customer inputs while their third-party providers remain disabled.
- Gift Circle/Ajo remains explicitly deferred.
- Product-specific gifting remains closed until recipient redemption can be technically restricted to the sender-selected product or merchant.
- See `docs/STAGE-9.5.160-DEFERRED-GIFTING-AND-PARTNER-SERVICE-CONTRACTS.md`.


## 48. Customer Surprise delivery tracking — Stage 9.5.161
- Added a private authenticated tracking page for sender-owned physical card orders, fulfilment state, parcels, carrier links and delivery timeline.
- Uses existing sender-scoped RLS and excludes internal procurement, recipient and delivery-agent information.
- Linked from the customer dashboard and Surprises page.
- See `docs/STAGE-9.5.161-CUSTOMER-SURPRISE-DELIVERY-TRACKING.md`.


## 49. Rewario signature envelope artwork — Stage 9.5.162
- Added premium envelope artwork for the digital gift reveal journey, with the official integrated ribbon-R centred in the champagne-gold and emerald wax seal. The standalone seal and both envelope illustrations reuse the approved logo path geometry; the mobile app icon remains separate.
- Added the envelope to the recipient reveal page before PIN entry; the existing secure reveal and book-fold opening remain unchanged.
- See `docs/STAGE-9.5.162-REWARIO-SIGNATURE-ENVELOPE-ARTWORK.md`.


## 50. Admin pricing governance workspace — Stage 9.5.163
- Added a private, read-only pricing configuration workspace for categories, rules and itemised components.
- Backend access requires global `manage_pricing` permission and persistent rate limiting.
- Pricing rule writes and activation remain separate until maker-checker governance is implemented; no prices are fabricated or seeded.
- See `docs/STAGE-9.5.163-ADMIN-PRICING-GOVERNANCE-WORKSPACE.md`.


## 51. Regional support administration — Stage 9.5.164
- Added a private admin workspace and server endpoint for configured regional operating settings and support contacts.
- Access requires global `manage_regional_support` permission; endpoint reads are rate-limited and bounded.
- The page is read-only pending a separate audited regional settings mutation workflow.
- See `docs/STAGE-9.5.164-REGIONAL-SUPPORT-ADMIN-WORKSPACE.md`.


## 52. Corporate gifting customer workspace — Stage 9.5.165
- Added a private business workspace for owned/member corporate accounts, approved brand profiles and campaign history.
- Eligible members of active verified accounts can create audited, idempotent campaign drafts; drafts are not approved, funded or sent.
- See `docs/STAGE-9.5.165-CORPORATE-GIFTING-CUSTOMER-WORKSPACE.md`.


## 53. Trusted physical card price preview — Stage 9.5.166
- Customers can request a price preview for their own unpaid card-only order draft.
- The backend selects active NGN pricing rules by delivery location and calculates with integer minor units; client-supplied amounts are never accepted.
- Only customer-visible component labels and amounts are returned. Missing/incomplete pricing rules fail closed.
- This is a preview only; quote persistence, acceptance and payment hand-off remain separate release work.
- See `docs/STAGE-9.5.166-TRUSTED-PHYSICAL-CARD-PRICE-PREVIEW.md`.


## 54. Delivery Operations Monitoring

- [x] Permission-protected read-only fulfilment and parcel monitoring workspace.
- [x] Status filtering, bounded pagination, carrier references and delivery milestone visibility.
- [x] Private-field exclusion for recipient contacts, addresses, delivery instructions, supplier/procurement data and internal notes.
- [ ] Transactional status transitions, immutable fulfilment events, warehouse inspection, dispatch assignment, delivery attempts and proof-of-delivery controls.

## 55. Pricing rule maker-checker workflow — Stage 9.5.168
- [x] Admin pricing workspace accepts new fixed/per-unit pricing rule proposals and component amounts.
- [x] Proposals remain pending until a different authorised administrator reviews them.
- [x] Database decision RPC locks the request and atomically creates/activates approved rules with their components; rejection creates no live pricing row.
- [x] Physical Surprise proposals require the complete eight-component price structure.
- [x] Both endpoints enforce `manage_pricing`, JWT verification, rate limits and service-role-only RPC access.
- [ ] Extend governance to safe edits/versioning of existing rules, regional scoped approval and richer pricing methods after the current create-only workflow is verified.
- See `docs/STAGE-9.5.168-PRICING-RULE-MAKER-CHECKER.md`.
