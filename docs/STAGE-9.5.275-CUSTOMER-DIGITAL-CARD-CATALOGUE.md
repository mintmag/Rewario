# Stage 9.5.275 — Digital Gift Card Catalogue Integration

## Implemented on the development branch
- Added an authenticated, rate-limited customer catalogue endpoint backed by the existing `gift_design_categories` and `gift_card_designs` tables.
- Catalogue results are limited to active, published, currently available designs that support `digital_gift`, have a configured preview asset, and do not require an unconnected premium-design charge.
- Private preview objects are returned only as short-lived signed URLs. Storage bucket names, object paths, renderer internals, supplier records and internal pricing are not returned to customers.
- Added occasion filtering, text search, 24-item pagination, lazy-loaded card previews and selected-card state directly inside the Send Gift journey.
- Gift creation accepts a card-design UUID, resolves it again on the server, rejects designs that are no longer eligible, and snapshots the trusted design version/configuration into the gift record.
- Idempotent gift retries must retain the original card selection.
- The fixed Rewario Signature envelope remains separate from the selected greeting-card artwork.

## Deliberate launch controls
- Designs without real preview artwork are not shown as finished customer choices.
- Premium catalogue designs remain excluded until a trusted server-side price/checkout path can charge and reconcile them correctly.
- The existing deterministic Card Studio design payload remains a secondary fallback; this catalogue does not claim unrestricted AI image generation.
- No artwork has been fabricated, copied from third-party card websites or published by this change. Rewario must add artwork it owns or has a documented commercial licence to use.

## Verification and release boundary
- Added regression coverage for authenticated catalogue access, publication/availability controls, signed preview URLs, server-side design validation and gift-create integration.
- This change is branch-only. It does not deploy the Edge Function, apply a production migration, publish artwork, merge the pull request or change production.
- Before launch, the catalogue still needs real approved design records and artwork, plus an authorised admin workflow for uploading assets, recording commercial-use rights, reviewing and publishing designs.

## Recipient reveal and physical Surprises integration
- Digital recipient reveal now resolves the selected catalogue design from the trusted gift snapshot and signs its private preview asset for the account-free recipient session. The recipient sees the actual selected card artwork rather than the default vector-composer fallback.
- Physical Surprises now displays signed artwork previews in its design choices and front-card preview. Physical order creation revalidates the selected design against the `physical_surprise` context and snapshots its trusted artwork/configuration identity.
- Physical and digital catalogue endpoints do not return private Storage object paths. Premium designs remain excluded from both customer catalogues until the trusted pricing workflow can account for their additional charges.
