# Stage 9.5.75 — Master Feature Preservation and Design Journey Audit

## Objective
Establish a binding no-omission register for Rewario and audit the existing repository against the required digital and physical envelope/card experiences before continuing implementation.

## Delivered
- Added `docs/MASTER-PRODUCT-ARCHITECTURE-FEATURE-REGISTER.md`, covering product boundaries, user journeys, security, design, shared capabilities, admin, partner services, rewards, roadmap and stage sequencing.
- Linked the register from the repository README.
- Recorded digital envelope, inner digital gift card, physical card, physical envelope, physical packaging and app icon as separate design/asset families.
- Preserved all deferred features as roadmap requirements rather than treating them as cancelled.
- Recorded the production boundary: repository-only changes; no live Supabase migration, deployment, secrets, provider activation, webhooks, scheduled production jobs or customer contact.

## Existing foundations verified
- Migration 009 provides reusable gift design categories, gift-card designs, design assets, personalisation rules and immutable gift design/personalisation snapshots. Its `supported_contexts` includes digital gifts, physical surprises, Gift Circles and corporate gifts.
- Migration 013 provides Surprises card-only/product-plus-card/product-only order types and physical card design and personalisation snapshots.
- Migration 014 provides print specifications/options/jobs, personalisation approval/revisions, packaging options/jobs, production batches and purchase-time print/packaging snapshots.
- Migration 015 provides physical delivery zones, delivery options, zone-option availability, fulfilment, parcel tracking and proof-of-delivery structures.
- Digital recipient reveal and separate redemption authorisation already have backend contracts, Edge Functions, session protections and tests.
- Surprises card-only draft API and pure NGN-kobo pricing calculator already exist.

## Confirmed implementation gaps
1. The current `customer/gifts/create.html` sender form does not present a digital envelope catalogue or an inner gift-card design selector.
2. The current gift creation screen does not preview the chosen envelope/card composition before payment.
3. The recipient reveal page currently presents the PIN form and revealed content; the current `css/gift-reveal.css` does not implement the complete animated envelope opening sequence (flap, seal, card emergence and reveal transition).
4. Migration 009's generic `gift_card_designs` and asset-role catalogue is not, by itself, proof of a distinct digital envelope catalogue, animation state model or interactive envelope renderer. These must be implemented explicitly, with separate design roles/contexts and safe asset delivery.
5. The Surprises draft parser/API does not yet capture the selected physical card design, physical envelope/presentation choice, print option, packaging option or delivery option as a complete customer-facing design/fulfilment journey.
6. Physical card and packaging tables exist, but the customer UI, selection validation, immutable option snapshots, quote resolution and fulfilment integration are not complete.
7. Existing design records and schema support do not mean production-ready catalogue assets exist. Verify actual published assets and admin management before marking the design catalogue complete.

## Architectural rules for subsequent stages
- Digital envelope and digital inner gift card are distinct selectable/previewable design objects. The envelope-opening animation is a separate interaction from the card artwork.
- Physical greeting card and physical envelope/packaging are distinct selections and production artefacts. They must not reuse the digital envelope animation as a physical production specification.
- App icon, signature envelope seal, primary ribbon-R logo, digital envelope, digital card, physical card, physical envelope and outer packaging must retain their distinct asset roles.
- The sender's design selections and personalisation must be validated against active published server-side catalogue records and saved as immutable purchase/order-time snapshots.
- A design selector must not accept arbitrary HTML/JavaScript from customer input. Use safe structured design configuration and allow-listed assets.
- Preview is not proof of purchase, payment or fulfilment. Payment and production status remain server-authoritative.
- Use reduced-motion and accessible alternatives for the digital envelope opening animation.
- Do not seed invented print, packaging or delivery prices. Do not mark an option as available unless its active configuration and zone coverage are verified.

## Next sequence
1. Define distinct digital envelope design data and asset roles/renderer contract alongside the existing inner gift-card design catalogue.
2. Build the authenticated sender design-selection and live preview flow, persisting both design selections and personalisation snapshots in the gift draft.
3. Build recipient envelope opening/reveal presentation after successful PIN verification, retaining strict credential separation and accessible reduced-motion fallback.
4. Define physical envelope/presentation option data and connect the physical card, print, packaging and delivery selections to the Surprises order contract.
5. Continue trusted delivery-zone/rule resolution, quote persistence/acceptance, payment and fulfilment only after validated selections exist.

## Verification and non-production status
- This stage is a product/architecture preservation and repository audit; it does not claim the above design journeys are implemented.
- No database migration has been applied to the connected Supabase project.
- No Edge Function has been deployed; no production provider or customer contact has been activated.
