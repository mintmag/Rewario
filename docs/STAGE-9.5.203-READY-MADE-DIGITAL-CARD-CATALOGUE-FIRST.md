# Stage 9.5.203 — Ready-made digital card catalogue first

## Product decision
Ready-made cards are the default path for personal digital gifting. Card Studio is optional and secondary. A customer should be able to choose an occasion, browse finished catalogue entries, select one, write a message and continue without describing or creating artwork.

## Implementation
- The Create Gift page places the catalogue before the gift value and message fields.
- The primary navigation points to the ready-made catalogue rather than Card Studio.
- Search copy explicitly invites occasion terms such as birthday and wedding.
- Card Studio remains available as an optional custom-design path; gift sending does not depend on it.
- The first published collection is seeded through a database migration: 16 occasion categories × 20 distinct motif compositions = 320 active digital-only design records. Categories include birthday, wedding, anniversary, romance, condolences, Mother's Day, Father's Day, graduation, congratulations, thank-you, encouragement, Christmas, Eid, new baby, corporate gifting and just-because.
- Catalogue designs remain separate from physical Surprises and physical print specifications.
- The Super Admin seed endpoint remains idempotent for environments where the collection has not yet been migrated; it does not overwrite existing administrator changes.

## Release and quality boundary
The seeded catalogue records are immediately selectable vector compositions generated from approved motifs, palettes and layout variants. They are not represented as 320 individually commissioned illustrations. The first featured design is the promised luxury birthday card: deep burgundy, red roses and a champagne-gold heart. Further curated artwork can replace or augment individual catalogue entries without changing the customer's occasion-first selection journey. Validate actual rendered previews and mobile selection before production release.
