# Stage 9.5.162 — Rewario signature envelope artwork

## Design
- Added a dedicated closed-envelope illustration for the recipient's digital gift reveal journey.
- The envelope uses Rewario's deep wine-red finish, champagne-gold edging and satin ribbon, with a restrained emerald accent.
- The wax seal is a separate plain geometric medallion. It contains no R monogram or ribbon emblem.
- The envelope carries a discreet Rewario wordmark; the mobile app icon and standalone seal remain plain.
- Artwork is a scalable SVG and is displayed before the recipient enters the reveal PIN.

## Experience
- Added the artwork to the private recipient reveal page.
- Responsive styling preserves the envelope proportions on mobile and desktop.
- The existing secure reveal flow and book-fold card opening sequence remain unchanged.

## Validation
- Route-loading regression checks verify the envelope asset and its use on the reveal page.
- No recipient secret or gift value is embedded in the artwork.
