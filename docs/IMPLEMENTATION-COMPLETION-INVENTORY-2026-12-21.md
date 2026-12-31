# Rewario implementation inventory — 21 December 2026

## Snapshot
- Branch: `feature/rewario-architecture-continuation`
- Snapshot commit: `223dbb1a28a1c18e105976f88f39d8b4ba929439`
- Tracked files: 663
- One-byte non-marker files: 19
- Directory marker files: 49
- Empty directories at this snapshot: 13

This is an implementation inventory, not a declaration that every non-empty file is complete. Non-empty files still require functional, security, accessibility and integration review.

## Empty implementation files requiring disposition

### Frontend services
- `js/services/corporate.service.js` — corporate account, brand, campaign and batch workspace.
- `js/services/delivery.service.js` — delivery tracking and customer-facing delivery state.
- `js/services/gift-circle.service.js` — deferred; Gift Circle/Ajo is not in the current launch scope.
- `js/services/gift-this.service.js` — one-time gifting from catalogue/recipient selection.
- `js/services/location.service.js` — Nigerian states, cities, delivery and support-location lookup.
- `js/services/mobility.service.js` — ride-fare gifting adapter; external mobility provider remains unconfigured.
- `js/services/travel.service.js` — travel-ticket gifting adapter; external travel providers remain unconfigured.

### Edge Function entry points
- `supabase/functions/admin-actions/index.ts` — privileged admin action router; must use strict action allow-list and server-side RBAC.
- `supabase/functions/calculate-order-price/index.ts` — trusted quote calculation; no client-submitted amount may be trusted.
- `supabase/functions/gift-circle/index.ts` — deferred with Gift Circle/Ajo.
- `supabase/functions/gift-this/index.ts` — catalogue-to-recipient gifting workflow.
- `supabase/functions/partner-webhooks/index.ts` — external partner callback verification; no unverified callback may mutate orders or money.
- `supabase/functions/process-delivery/index.ts` — internal delivery job processor with immutable custody events and idempotency.
- `supabase/functions/process-notification-response/index.ts` — authenticated inbound response processing with replay protection.
- `supabase/functions/regional-support/index.ts` — regional customer-support routing and contact retrieval.
- `supabase/functions/send-voice-call/index.ts` — recipient call orchestration; voice provider remains a disabled adapter until approved.

### Styling and site metadata
- `css/admin.css` — shared administration styles.
- `css/partner-services.css` — shared partner-service styles.
- `sitemap` — invalid one-byte placeholder. Replace with a standards-compliant sitemap after the canonical public domain is confirmed; never publish a guessed domain.

## Empty directories
- `admin/locations`
- `admin/partner-services`
- `admin/pricing`
- `admin/reports`
- `admin/settings`
- `admin/staff`
- `admin/surprises`
- `shared/components`
- `shared/gift-design-system`
- `shared/media-recorder`
- `shared/message-studio`
- `shared/notification-engine`
- `supabase/functions/redeem-gift` — legacy marker; active redemption is implemented through the current authorisation/order endpoints. Remove only after confirming no deployment or documentation reference depends on this path.

## Deliberate integration boundaries
The following are not unfinished business logic; they are external dependencies that must remain disabled until approved and configured:
- Payment gateway merchant credentials and live webhooks.
- Airtime/data and bill-value provider credentials and production routing.
- SMS, WhatsApp, email and voice-call delivery provider credentials.
- Logistics/carrier and mobility/travel provider credentials.
- Production pricing/printing/delivery rates that Rewario has not yet approved.

The platform must have complete validation, provider interfaces, idempotency, audit and failure-state handling before those credentials are added. An unconfigured provider must fail closed, never simulate success.

## Additional incomplete-work audit required
- Review every non-empty HTML/JS/TS/CSS file for disabled controls, TODOs, dead navigation, fake data, placeholder responses, missing endpoint connections and incomplete error handling.
- Complete customer, recipient, corporate, admin, staff, supplier, merchant, partner and delivery experiences.
- Finish the Rewario ribbon-R identity, envelope exterior decoration, plain app icon and plain wax seal, digital envelope reveal and book-fold gift-card design as one consistent visual system.
- Keep all customer-facing copy natural and focused on customer actions and outcomes. Never expose internal development notes, supplier procurement details, API configuration or implementation workarounds.

## Release boundary
All changes remain on the development branch. This inventory and code work do not authorise production migrations, production Auth setting changes, provider activation, deployment or PR merge.
