# Stage 9.5.225 — Signature Card Composition Engine

## Implemented

- Added a renderer-agnostic SVG compositor for the Rewario signature card family.
- Keeps the exact 600 × 840 (5:7) portrait canvas and selects the approved front, inside or back artwork.
- Composes bounded sender/recipient names, gift-value labels and sender messages without changing the artwork's aspect ratio.
- Preserves message line breaks and wraps long text into readable lines.
- XML-escapes all user-controlled text and rejects control characters, overlong fields and messages that cannot fit legibly on one card panel; content is never silently clipped.
- Optional portrait composition accepts only a bounded WebP data URI. The caller must obtain the image through the separate private, audited portrait-access flow; this module does not fetch private storage or grant access.
- Supports framed, circular and editorial portrait presentation contracts. The output remains a single portrait card, never a landscape spread or book-fold.

## Recipient reveal acceptance requirement

This compositor does not replace or bypass the recipient reveal. The sealed envelope, seal release, flap opening, physical card emergence from inside the envelope pocket and same-card transition into the reading scene remain the required recipient sequence from Stage 9.5.224. The compositor supplies card artwork/content only; reveal timing and motion remain owned by the recipient reveal experience.

## Boundaries

- This is the SVG composition engine, not yet a deployed rendering service or a final print-ready PDF pipeline.
- A trusted renderer must independently obtain portrait access from the internal 45-second access endpoint, convert the approved image to a bounded WebP data URI, call the compositor and return a no-store response.
- The customer browser must never receive the renderer secret, private storage path or a long-lived portrait URL.
- Print proof revisions, sender proof approval, immutable proof storage and printer dispatch remain separate stages.
- No Supabase migration, Edge Function deployment, worker secret provisioning or printer contact was performed.

## Regression coverage

Deno tests cover the 5:7 canvas, side-specific artwork, message and sender composition, XML escaping, line-break preservation, invalid text rejection and strict WebP portrait input validation. Test execution still needs CI/runtime confirmation.
