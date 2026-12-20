# Stage 9.5.107 — Shared Website and PWA Application Architecture

## Purpose

Turn Stage 9.5.106's website/PWA decision into a concrete frontend architecture that can be implemented incrementally without creating separate websites, customer accounts or duplicated business logic.

This stage defines the browser application boundary and route contract. It does not claim that all listed screens are implemented or connected to live backend services.

## 1. Architecture decision

Keep the current lightweight browser-native foundation for the next implementation increments:

- Semantic HTML pages with native ES modules.
- Shared CSS design tokens and component stylesheets.
- Shared JavaScript services for Supabase access and calls to authenticated Edge Functions.
- No client-side framework migration solely for fashion or novelty. Reassess only if measurable complexity, accessibility or maintainability justifies it.
- No duplicated business rules in page scripts. Monetary, payment, gift eligibility, fulfilment, authorization and service availability decisions remain server-authoritative.
- One origin and one shared backend for public website, customer portal, recipient journeys and authenticated operations portals. Separate hostnames may be introduced later as routing/deployment boundaries, not as separate products.

The browser is an untrusted client. Hiding a link, disabling a button or checking a role in JavaScript never grants or protects access.

## 2. Route families and access boundaries

The following route map is the canonical target. Existing routes may be migrated gradually; do not break working deep links without a redirect.

### Public and SEO-indexable

- / — public homepage.
- /services/ — service overview.
- /gifts/ — Digital Gift Cards overview and public information.
- /surprises/ — Rewario Surprises overview and public information.
- /how-it-works/ — customer education.
- /help/ and /contact/ — public help and support entry points.
- /legal/ — public policies and terms.
- /marketplace/ — only approved customer-facing merchants and products; never supplier-only sourcing records.

Only pages with truthful, currently applicable public content may be indexed. Service state controls transactional calls and the public service presentation. A coming-soon service can have an informational page; a disabled service must not advertise a working checkout.

### Customer-authenticated

- /auth/ — sign-in, sign-up, recovery and verification.
- /account/ — profile, security and preferences.
- /dashboard/ — customer dashboard.
- /gifts/create/ — create a digital gift draft.
- /gifts/history/ — sender gift history.
- /gifts/payment-return/ — payment return and server verification status.
- /surprises/create/ — create a physical Surprise order.
- /orders/ — customer order history and safe tracking.
- /wallet/ — customer-facing credit and ledger summaries, subject to actual wallet product rules.
- /support/ — authenticated support and dispute journeys.

The customer session must be verified with Supabase Auth. Ownership and row access are enforced by RLS and server-side checks. A customer may only see the customer's own records and explicitly shared gift/order information.

### Recipient-facing

- /recipient/reveal/ — secure recipient reveal journey.
- /recipient/redeem/ — secure redemption journey.
- /recipient/track/ — recipient-safe delivery status where supported.

Recipient pages may permit a guest flow when product rules allow it, but the browser must never receive stored PIN hashes, redemption-secret hashes, raw secrets before authorized verification, internal supplier identifiers or unrelated customer data. Secret-bearing pages must be noindex and must not place credentials in URLs, analytics, browser history or referrer-bearing links.

### Authenticated operations and partner portals

- /ops/ — staff operations workspace.
- /ops/admin/ — super-admin and delegated administration.
- /ops/fulfilment/ — picking, packing, item scans and custody checkpoints.
- /ops/procurement/ — supplier quote requests, availability and purchase approval.
- /partner/supplier/ — supplier-specific assigned procurement tasks only.
- /partner/courier/ — courier-company jobs and delivery evidence for that company.
- /partner/rider/ — rider's assigned jobs and minimum delivery data.

Each portal has its own navigation and server-enforced role/scope. Suppliers do not inherit merchant visibility. Courier companies do not inherit supplier access. Riders do not see sender payment information, gift secrets, supplier details or full customer profiles. Staff only see information required for their assigned duties.

## 3. Shared browser application layers

1. **Page layer:** HTML templates and page-specific presentation only.
2. **Shared UI layer:** navigation, form controls, status messages, accessible dialogs, loading states and responsive layout.
3. **Session layer:** Supabase Auth session handling, verified-user checks, sign-out handling and session expiry.
4. **Service layer:** typed/validated wrappers for Edge Function calls and approved read-only Supabase queries.
5. **Backend layer:** Edge Functions, database constraints, RLS, ledger, idempotency, audit and provider integrations.

A page must not directly write privileged tables, trust client-calculated totals, or use service-role credentials. Browser Supabase configuration contains only the project URL and publishable/legacy anon key.

## 4. Service availability contract

The browser may fetch a public service-availability projection for display, but the projection is not authority to transact.

The projection should contain only:
- service code;
- public state (disabled, coming_soon, enabled, paused);
- customer-safe display copy where approved;
- public effective timestamp/version.

It must not expose admin identity, internal reason, audit details, deployment secrets or operational readiness notes.

Every create, checkout, gift issue, reveal, redemption, order, procurement and fulfilment action must check the authoritative state and the caller's authorization server-side. The server must distinguish:
- new transaction blocked by current state;
- existing paid gift/order servicing still permitted;
- refund, reversal, support and reconciliation actions that remain available during pause.

The detailed database state machine, permission matrix and audited mutation contract belong to the service-configuration backend stage.

## 5. Website and PWA behavior

- The website remains fully usable in desktop, tablet and mobile browsers.
- PWA installation is an enhancement, never a prerequisite for sending or receiving gifts.
- Public shell assets may be cached with versioned cache names and controlled invalidation.
- Do not cache authenticated HTML responses, customer records, gift credentials, payment responses, recipient contact details, staff/partner data or private tracking payloads.
- Never replay a payment, gift issue, redemption, fulfilment scan or order mutation from an offline queue.
- Offline drafts must be explicitly labelled as local/unsubmitted and must not imply successful server submission.
- On reconnect, the client must fetch current service state and server transaction status before offering a retry.
- A failed service-worker update must not prevent normal online website operation.

## 6. Accessibility, responsive design and performance

- Use semantic landmarks, logical heading order, keyboard-operable navigation, visible focus, labels and accessible validation/error announcements.
- Respect reduced-motion preferences. Motion is subtle and non-blocking; no animation may delay access to a primary action.
- Design from small screens upward while retaining complete desktop layouts.
- Use responsive images, explicit image dimensions, lazy-load below-the-fold media and avoid blocking third-party scripts.
- Load only the page-specific JavaScript and CSS needed for the current route.
- Avoid unnecessary dependencies and duplicate requests.
- Establish performance budgets and measure real-device performance before tuning; do not trade security, transaction integrity or feature completeness for superficial speed scores.

## 7. SEO and privacy boundary

- Public pages use unique titles/descriptions, canonical URLs, semantic content, social metadata, sitemap inclusion and accurate structured data where appropriate.
- Authenticated, recipient-specific, checkout, payment-return, tracking, support-case, admin, supplier, staff, courier and rider pages are noindex and excluded from sitemap.
- Apply appropriate cache headers to private responses; do not rely on robots.txt as access control.
- No personal information, gift credentials, tracking bearer tokens, payment references or private metadata in URLs, page titles, structured data, analytics or public logs.
- Do not pre-render private content into public HTML or expose it through client-side configuration.

## 8. Implementation sequence

1. Audit existing HTML, CSS, JS modules and direct links; preserve existing working routes.
2. Consolidate shared responsive header/footer/navigation and accessible status components without a framework rewrite.
3. Establish a single route map and safe route/session guard conventions.
4. Add a public, non-sensitive service-availability projection and render service states consistently.
5. Implement customer and recipient routes using the shared services layer.
6. Implement role-specific operations and partner portals only after the corresponding backend permission contracts exist.
7. Add PWA caching restrictions and offline-draft behavior with security regression tests.
8. Add route-level SEO/noindex/canonical behavior and automated checks.
9. Run browser, accessibility, mobile/desktop, security and deep-link tests before release.

## 9. Acceptance criteria

- Every public route works when opened directly and refreshed.
- Website journeys work without installing the PWA.
- Website and PWA use the same authenticated identity and backend records.
- All four Digital Gift Card / Rewario Surprises launch combinations render correctly.
- Hiding a route or changing browser state cannot bypass backend authorization or service-state enforcement.
- Guest recipient access is limited to the exact gift/operation authorized by the secure server flow.
- Private pages and data are not cached or indexed.
- No offline UI claims a critical transaction succeeded without server confirmation.
- Mobile and desktop layouts retain full functionality.
- Supplier, merchant, courier, rider and staff information boundaries are tested independently.

## Implementation boundary

This is the frontend architecture and route contract for the next build increments. It does not claim that the target routes, portals, service-state projection or production PWA caching policy are all implemented. The next backend stage must establish the authoritative service configuration and audited authorization contract before the frontend can rely on it.