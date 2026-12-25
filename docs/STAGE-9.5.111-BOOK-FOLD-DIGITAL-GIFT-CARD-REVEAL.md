# Stage 9.5.111 — Book-fold digital gift-card reveal presentation

## Product decision

Rewario's gift card is a landscape book-fold presentation card, not a flat invitation, postcard or single-panel greeting card. The physical card is removed from its envelope while closed and opened like a small book. The digital recipient experience should reflect the same two-panel interior composition.

## Implemented in this repository branch

- Reworked the post-verification recipient reveal presentation into a two-panel book-fold card.
- The left interior panel displays the sender identity and personal message.
- The right interior panel displays original and remaining gift value, reference and current gift state.
- The closed cover uses the Rewario wine-red signature logo presentation.
- The cover opens from the centre-fold side only after the reveal API has returned successfully and the protected gift content has been placed in the hidden reveal panel.
- The existing separate reveal PIN and redemption secret flows remain unchanged.
- Added a reduced-motion path that presents the interior directly without the cover animation.
- Added a route regression test for the book-fold structure, post-verification opening and reduced-motion fallback.

## Security boundary

- No sender message, gift amount, gift reference or redemption state is added to the page before successful server-side reveal verification.
- The book-fold animation is presentation only. It does not grant access, verify credentials, authorize redemption or change gift value.
- The reveal PIN remains separate from the redemption secret.
- No credentials or secrets are placed in image URLs, query strings or browser storage.

## Verification

The shared Deno test workflow includes the new route regression test and already type-checks browser JavaScript. Completion must be determined from the current GitHub Actions run; committed tests alone are not evidence of a passing run.

## Not included in this stage

This stage implements the book-fold inner-card presentation after reveal. It does not claim that the separate digital-envelope catalogue, envelope flap/seal animation, sender-side independent envelope and inner-card selection, or physical print-production workflow is complete. Those remain separate implementation stages.


## Stage 9.5.222 — Greeting-card proportion refinement

The earlier exercise-book impression has been corrected in the recipient presentation. The digital card is now rendered as a slim landscape folded greeting card:

- The closed front cover occupies only the right half of the folded card and opens from the centre crease.
- The open card is a flat two-panel spread with a restrained centre fold, fine paper border and light shadow.
- The sender's message remains on the left; gift value and reference remain on the right.
- Thick stacked-page styling, oversized book-like depth and the full-spread front cover have been removed.
- Mobile proportions remain landscape, with compact but readable content and internal message scrolling where needed.
- The envelope PIN verification, reveal-session authorization and separate redemption-secret flow are unchanged.

The earlier book-fold terminology describes the two-panel structure only; the intended product appearance is a premium greeting card, not an exercise book.


## Design status — superseded

This historical implementation note describes the former book-fold presentation. It is superseded by [Stage 9.5.223 — Signature portrait card and brand asset correction](STAGE-9.5.223-SIGNATURE-PORTRAIT-CARD-AND-BRAND-ASSET-CORRECTION.md). The active Rewario card design is a single flat 600 × 840 (5:7) portrait card with separate front, inside and back artwork. The book-fold asset and customer-facing book-style presentation have been removed.
