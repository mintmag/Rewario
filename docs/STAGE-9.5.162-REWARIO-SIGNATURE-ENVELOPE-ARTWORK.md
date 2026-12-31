# Stage 9.5.162 — Rewario signature envelope artwork

## Design
- Added a dedicated closed-envelope illustration for the recipient's digital gift reveal journey.
- The envelope uses Rewario's deep wine-red finish, champagne-gold edging and satin ribbon, with a restrained emerald accent.
- The centre of the wax seal carries the official integrated Rewario ribbon-R symbol, reusing the approved logo path geometry rather than a substitute ornament.
- The seal uses champagne-gold embossing with the emerald ribbon detail. The mobile app icon remains a separate plain design.
- Artwork is a scalable SVG and is displayed before the recipient enters the reveal PIN.

## Experience
- Added the artwork to the private recipient reveal page.
- Responsive styling preserves the envelope proportions on mobile and desktop.
- The sealed envelope remains the entry point to the recipient reveal. The card that emerges is now the single 5:7 portrait-format Rewario signature card; no book-fold spread is used.

## Validation
- Route-loading regression checks verify that the standalone seal, signature envelope and closed reveal envelope all reuse the nine official ribbon-R paths from `logo.svg`, and that the standalone seal defines both gold and emerald gradients.
- The artwork remains a presentation asset only; it does not alter recipient PIN or gift-value security.
- No recipient secret or gift value is embedded in the artwork.
