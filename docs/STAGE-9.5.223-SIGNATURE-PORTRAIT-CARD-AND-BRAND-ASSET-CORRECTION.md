# Stage 9.5.223 — Signature portrait card and brand asset correction

## Customer card artwork

- Replaced the book-fold presentation with a single, flat 600 × 840 SVG card artwork (5:7 portrait ratio).
- Added separate front, inside and back artwork surfaces, each on the same 600 × 840 coordinate system.
- Customer preview presents one side at a time. It does not simulate a thick stack, central book spine, or landscape spread.
- The sender's message and approved portrait are composed on the inside surface.

## Envelope and signature

- The homepage continues to use the supplied decorated closed-envelope artwork, including its burgundy-and-gold finish and integrated ribbon-R seal.
- Recipient reveal envelope artwork continues to use the dedicated signature envelope asset and integrated ribbon-R seal.
- Physical card front/back artwork now uses the transparent Rewario light wordmark with the official integrated ribbon-R mark, rather than using a wax-seal graphic as the card logo.

## Print geometry

- Print trim specifications remain supplier-confirmed values; this change does not invent physical dimensions.
- The artwork aspect ratio is fixed at 5:7. Print specifications must match that ratio within a small production tolerance; the renderer must not stretch or crop the artwork to fit an incompatible trim.
- Bleed and safe-area geometry remains separate from the artwork. The artwork is scaled proportionally into the trim area and then extended to bleed by the trusted compositor.
- Front, inside and back remain distinct proof sides.

## Release boundary

This corrects the customer-facing card artwork and proof geometry contract. It does not itself create an immutable print proof, dispatch a print job, apply a Supabase migration, or deploy a production build. Supplier-confirmed trim dimensions and final proof approval remain required before printing.
