# Stage 9.5.85 — Full-Capability Product, Modular Delivery & Route Isolation

**Status:** Architecture decision and initial regression enforcement  
**Scope:** All Rewario customer, recipient, merchant, partner and administration experiences  
**Decision:** Preserve the complete product scope. Improve speed by delivering code and data by route, role, and user intent—not by removing capabilities.

## 1. Product capability is not a performance trade-off

Rewario must remain a complete, rich gifting and value platform. Performance work must not remove, simplify away or permanently defer an approved product capability merely to reduce the initial page payload.

The following remain distinct and fully supported product areas as their implementation stages are reached:
- Rewario Gifts, including flexible recipient-selected value redemption, digital envelope and inner-card personalisation, secure reveal, split redemption and lifecycle tracking.
- Rewario Surprises, including standalone physical cards, print/presentation choices, packaging, dispatch and delivery.
- Shared AI Message Studio, voice/video greetings and optional Gift Concierge.
- Gift Circles, corporate gifting, contextual Gift This, marketplace and merchant services.
- Partner Services, including separately integrated travel and mobility partners.
- Rewario Points and rewards, separate from Rewario Credit and financial ledger balances.
- Customer, recipient, merchant, partner, support and scoped administration workspaces.

A feature may be marked planned, in development, enabled or unavailable according to its real implementation and operational readiness. It must never be represented as available before it works, and it must not be discarded because it is not part of the initial download.

## 2. Progressive delivery model

### Route-level delivery
Each page loads its own entry point and styles. The public homepage remains static-first and does not initialise Supabase or load customer/admin feature modules. Gift creation, recipient reveal, dashboard and administration load separate entry points.

### Feature-level delivery
Within a route, large or optional capabilities should load when the user opens or requests them:
- Message Studio editor and AI generation controls when the sender opens that feature.
- Voice/video capture and playback tools when the user chooses media.
- Catalogue search, filters and rich previews when the relevant catalogue is opened.
- Merchant QR tools only in an authorised merchant journey.
- Admin analytics and reporting modules only for authorised admin roles and selected workspaces.

Use native dynamic imports or a measured bundling strategy when appropriate. Do not create one giant application bundle for every role and page.

### Data-level delivery
- Fetch the minimum useful first page of data, then paginate or load more.
- Fetch expensive previews and media only when needed.
- Use server-side filtering, pagination and narrow response DTOs.
- Avoid N+1 requests; batch related data and cache only safe, non-sensitive public reference data.
- Keep financial balances, gift secrets, order state and permissions authoritative on the server.
- Do not trade correctness or security for optimistic rendering of financial state.

### Role and permission boundaries
Code splitting is not authorisation. Every backend endpoint, database operation, storage object and privileged action must independently authenticate and authorise. Hiding a module in the browser never grants or denies access by itself.

## 3. User experience requirements

- Every feature must be discoverable in the correct journey and explain its availability.
- Loading states should be local to the component being loaded, not block the entire application.
- Failed optional modules should not make unrelated core journeys unusable.
- Retry controls should be clear and safe; payment, redemption and order retries must remain idempotent.
- Preserve complete functionality for users on slower connections, with graceful media fallbacks and resumable steps where appropriate.
- Keep navigation responsive and preserve browser history, keyboard operation, accessibility and reduced-motion support.

## 4. Initial implementation and regression checks

The current repository already uses separate browser entry points for:
- Public homepage: static HTML plus optional PWA registration.
- Customer dashboard: `js/app.js`.
- Gift creation: `js/gift-create.js`.
- Recipient reveal/redemption: `js/gift-reveal.js`.
- Gift redemption administration: `js/admin-redemptions.js`.

Added `js/route-loading.test.js` to assert that these routes do not accidentally load unrelated feature entry points or styles. The test is included in the Shared Infrastructure Tests workflow.

This is a route-isolation guard, not a complete bundle-size, network-waterfall, real-device or Core Web Vitals measurement. Those require browser-based performance testing and should be added to the release pipeline as the build and deployment architecture matures.

## 5. Non-negotiable acceptance rule

A performance optimisation is accepted only when:
1. The same approved feature set remains available to the appropriate user and role.
2. The feature remains secure and correctly authorised server-side.
3. Financial and operational invariants remain unchanged.
4. The optimisation improves measured loading, interaction, transfer or resource use—or reduces unnecessary work without degrading user experience.
5. Regression tests cover the relevant route, workflow and security boundaries.

**Rewario's goal is a powerful platform that feels fast—not a small platform that happens to load quickly.**
