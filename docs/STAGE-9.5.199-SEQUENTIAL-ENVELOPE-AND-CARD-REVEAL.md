# Stage 9.5.199 — Sequential digital envelope and book-fold card reveal

## Recipient experience

- After the server successfully verifies the recipient's reveal PIN, the closed Rewario envelope is presented as an animated scene.
- The envelope uses the official Rewario wax-seal SVG, including the integrated ribbon-R mark.
- The seal releases, the envelope flap lifts, and a card slips upward from the envelope.
- The envelope scene then transitions away and the existing two-panel book-fold gift card appears.
- The book-fold cover opens to reveal the sender message and gift-value panel.
- The reveal PIN and separate redemption secret remain separate. The animation does not grant access or authorize redemption.

## Accessibility and resilience

- The complete reveal response is populated only after the server-side reveal endpoint succeeds.
- Reduced-motion preferences skip the envelope animation and present the verified card directly.
- The sequence has a bounded fallback transition in case an animation event is not delivered.
- The book-fold card remains the semantic content surface; the envelope illustration is decorative.

## Verification

- Added regression checks for envelope-before-card ordering, official seal artwork, animation components, sequencing and reduced-motion fallback.
- Existing browser JavaScript syntax checks and shared infrastructure tests cover the recipient reveal module.
- A visual browser/device review remains advisable before production release, particularly for mobile viewport sizing and 3D flap rendering.

## Release boundary

This stage changes only the recipient presentation. It does not change reveal credentials, gift values, redemption authorization, database schema, provider configuration or media storage. No hosted Supabase migration, production deployment or PR merge was performed.


## Design status — superseded

This historical implementation note describes the former book-fold presentation. It is superseded by [Stage 9.5.223 — Signature portrait card and brand asset correction](STAGE-9.5.223-SIGNATURE-PORTRAIT-CARD-AND-BRAND-ASSET-CORRECTION.md). The active Rewario card design is a single flat 600 × 840 (5:7) portrait card with separate front, inside and back artwork. The book-fold asset and customer-facing book-style presentation have been removed.
