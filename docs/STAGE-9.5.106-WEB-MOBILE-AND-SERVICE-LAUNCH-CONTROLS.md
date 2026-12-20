# Stage 9.5.106 — Rewario Web, Mobile and Service Launch Controls

## Product decision

Rewario is a website-first and mobile-first platform simultaneously. The public website is a complete product surface, not a promotional landing page that sends every task to an app. The mobile experience is an installable Progressive Web App (PWA) sharing the same application services and data model. Native Android/iOS applications may be added later as additional clients.

The architecture must never make mobile app installation a prerequisite for browsing, sending a gift, redeeming a gift, checking an order, using support or managing an account, except where a specific operating-system capability is genuinely required and an accessible alternative is provided.

## 1. Customer-facing surfaces

### Full public website

- Responsive desktop, laptop, tablet and mobile browser layouts.
- Public home page, product/service discovery, help centre, FAQs, policies, contact/support and SEO landing pages.
- Full Digital Gift Card and Rewario Surprises journeys whenever each service is enabled.
- Account registration/sign-in, sender dashboard, recipient gift reveal/redemption, order history, payment return handling and customer-safe tracking.
- Accessible navigation, keyboard operation, readable typography, semantic page structure and clear loading/error/empty states.
- Website routes must work when opened directly, refreshed, shared or indexed where public and appropriate.

### Installable mobile PWA

- Installable from supported mobile browsers with a suitable manifest, icons and service-worker strategy.
- App-like navigation, responsive touch targets, mobile-optimised forms and camera/QR access only when explicitly needed and permission is granted.
- Same backend, account identity, authorization rules, catalogue, payments and transaction state as the website.
- Offline support is limited to safe static shell/public content and explicitly non-sensitive drafts. Never cache payment credentials, gift secrets, private recipient data, identity documents or privileged operational records in an unsafe service-worker cache.
- Critical financial and fulfilment actions require a live server-authoritative response; offline mode must not pretend an action succeeded.

### Future native applications

Native Android/iOS clients are optional future surfaces, not a separate platform. They must use the same secured APIs and authorization model. Do not create a second wallet, order database or product catalogue for native apps.

### Staff and partner portals

Admin, staff, supplier, courier-company and rider portals are separate authenticated experiences on the same platform, with role-specific navigation and server-enforced access. They may use dedicated subdomains or path namespaces later, but share the same identity, backend and audit system. Public SEO pages must never expose authenticated portal data.

## 2. Service launch controls

Rewario must support independent launch configuration for:

- Digital Gift Cards
- Rewario Surprises

The authorised super admin can set each service to one of these states:

1. **Disabled** — unavailable for customers; no checkout, order creation or redemption initiation.
2. **Coming soon** — public information page may be shown, but transactional actions remain unavailable.
3. **Enabled** — the complete customer journey is available, subject to operational readiness and geography.
4. **Paused** — temporarily stop new transactions while preserving access to existing orders, gifts, support, tracking, fulfilment, refunds and legally/contractually required servicing.

The platform must allow four launch combinations:
- Digital Gift Cards enabled; Rewario Surprises disabled.
- Rewario Surprises enabled; Digital Gift Cards disabled.
- Both enabled.
- Both disabled during maintenance or pre-launch.

This makes it possible to launch either service first or both together without rebuilding, renaming or duplicating the platform.

## 3. Launch-control safety rules

- Only a specifically authorised super-admin permission can change production service states. Delegated admins may be granted narrower scope only if expressly configured.
- Service-state changes require authenticated server-side authorization, audit record, actor, timestamp, previous state, new state and reason.
- A public/client-side flag is presentation only. Every Edge Function and database transaction entry point must independently enforce the authoritative service state.
- A stale browser, cached page, direct API call or old mobile PWA must not bypass a disabled/paused service.
- Pausing a service blocks new transactions, not customer access to already-issued gifts, active orders, support or legitimate refunds and reversals.
- Never cancel, erase, expire or strand existing paid customer obligations merely because a service is paused.
- For an in-flight checkout, server-side state and payment idempotency determine the outcome. Do not accept payment for a newly disabled service; do not mark a valid already-paid transaction failed merely because a flag changed after payment confirmation. Route ambiguous cases to reconciliation.
- Service launch state is distinct from payment-provider health, inventory availability, delivery coverage, promotions and feature flags. One must not silently override another.
- Keep a global emergency maintenance control separate from each service switch. It must preserve access to support and essential account/order servicing where possible.

## 4. Operational readiness before enabling a service

The Admin UI should show a readiness checklist and warnings, but the super admin remains responsible for an explicit launch decision.

### Digital Gift Cards readiness

- Payment provider and webhook verification tested.
- Gift issuance, secure reveal PIN and separate redemption credential flows tested.
- Merchant catalogue/offer and redemption eligibility checks active.
- Ledger, reservation, refunds, idempotency and reconciliation tested.
- Notification delivery and failure/retry handling configured.
- Customer support, dispute and fraud escalation procedures ready.

### Rewario Surprises readiness

- Marketplace listings and supplier sourcing approvals ready.
- Supplier price, availability, lead-time and procurement approval controls active.
- Item-level identity and custody checkpoints validated.
- Card-only and product-plus-card journeys tested as applicable.
- Staff fulfilment, packaging, recipient matching and parcel controls ready.
- Delivery coverage, eligible carrier/provider arrangements and proof-of-delivery process ready.
- Customer support, substitutions/refunds and failed-delivery procedures ready.

A checklist warning must not be represented as proof of legal compliance or a substitute for operational testing. Any required legal, licensing, privacy, payment or partner approval remains a separate launch gate.

## 5. SEO and public discovery

- Treat the public website as the canonical search-indexable property.
- Use crawlable semantic HTML, descriptive unique page titles and meta descriptions, canonical URLs, XML sitemap, robots rules, Open Graph/social metadata, structured data only where accurate, and internal links.
- Public product/service pages should be indexable only when the content is genuinely available and not misleading.
- Disabled or coming-soon services must not expose broken purchase pages or misleading availability. Use a controlled information/coming-soon page or appropriate noindex/redirect behavior based on the page's purpose.
- Authenticated dashboards, recipient-specific gift pages, tracking pages, checkout, admin, supplier, staff, rider and courier portals must be noindex and must not leak private data through metadata, server rendering, logs or sitemap entries.
- Never put gift PINs, redemption secrets, private tracking tokens or personal information in URLs, canonical tags, analytics events or SEO metadata.
- Performance and SEO must not be achieved by caching private financial or gift data.

## 6. Release and configuration management

- Store authoritative service launch state server-side in a controlled configuration record with explicit permissions and audit history.
- Separate development, staging and production settings. A development switch must never silently alter production.
- Changes to production launch state should support review/confirmation and an emergency pause path with reason capture.
- Feature rollout may be gradual by geography or cohort in later stages, but the two service-level switches remain independently controllable.
- Keep a visible release record of the enabled services, geography, responsible approver and time of change.

## 7. Delivery sequence

1. Establish shared web/PWA application shell, routing, responsive design tokens, accessibility and SEO foundations.
2. Establish server-authoritative service configuration and permissions/audit model.
3. Add server-side launch-state enforcement to each relevant checkout, order, gift issuance, reveal and redemption entry point.
4. Add Admin launch-control UI with readiness checklist and confirmation.
5. Test all four service combinations, direct API bypass attempts, stale clients, in-flight payment race conditions, pause/resume behavior and existing-customer servicing.
6. Complete service-specific operational readiness and legal gates.
7. Launch Digital Gift Cards, Rewario Surprises or both according to the super admin's approved launch plan.
8. Add native clients later only if business needs justify them.

## Implementation boundary

This stage records product and architecture requirements. It does not claim that website/PWA interfaces, launch controls or production configuration have already been implemented. They must be built, tested and reviewed in subsequent stages. No live Supabase setting or production service state is changed by this document.
