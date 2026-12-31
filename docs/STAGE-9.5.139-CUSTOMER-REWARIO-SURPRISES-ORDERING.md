# Stage 9.5.139 — Customer Rewario Surprises ordering surface

## Scope delivered
- Added a customer-facing `/customer/surprises/` page for the card-only physical gifting service.
- The journey reflects the agreed Rewario concept: a premium book-fold physical card can be sent on its own; no accompanying product is required.
- Added published design selection, card message, optional sender and recipient display names, recipient contact channels, delivery destination, preferred date, delivery instructions and surprise/contact-consent controls.
- Added responsive styling and accessible live status feedback.
- Added customer service contracts to load the customer-safe physical card catalogue and create an authenticated, idempotent order draft.
- Added the dashboard navigation entry.

## Operational and safety boundaries
- Only card-only orders are exposed. Product-plus-card ordering remains future scope.
- The page does not display supplier identities or internal procurement information.
- No payment is collected. The existing order endpoint creates an unpaid draft; trusted pricing, production availability, packaging, service charges, delivery charges and payment must be confirmed separately.
- Recipient calls require an explicit customer confirmation that the recipient authorised contact.
- The customer must be authenticated before creating an order draft.
- The published catalogue is read through the existing customer-safe Edge Function. If runtime Supabase configuration is not ready, the interface reports that the catalogue is unavailable and disables order submission.
- No API secret is stored in browser code.

## Database and release boundary
- No new migration was added.
- No live Supabase migration, Edge Function deployment, payment activation, PR merge or production deployment was performed.
- Existing backend contracts are reused without claiming that the live project is configured.

## Next code-first work
Continue filling the customer-facing account, support, digital gift, media studio, marketplace, standalone value-service and partner-service journeys. Then complete customer dashboard history and status surfaces before shifting to the full admin and operations folders. Database reconciliation remains deferred until the agreed application folders and files are substantially complete.
