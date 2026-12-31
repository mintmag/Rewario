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

## Protected card-library administration
- Added `/admin/gift-cards.html` and `admin-gift-card-catalogue` for creating design drafts, uploading preview artwork, and publishing, pausing or archiving designs.
- Artwork is uploaded to a dedicated private Storage bucket created on the first authorised upload. The endpoint checks file signatures and MIME types, enforces a 15 MB limit, and rolls back object/metadata changes if persistence or rights auditing fails.
- Upload requires a rights basis, licensor/rights holder, licence title, commercial-use attestation, source URL where applicable, and an administrative reason. The rights record is written to the audit log against the exact asset. Publication fails closed unless an active preview asset and matching commercial-use audit record exist.
- Design drafts can be assigned to Digital Gifts, Surprises or both. Published design records are not edited in place; the admin flow keeps changes to drafts and preserves existing published gift snapshots.

## Live database readiness check
At the time this stage was developed, the connected Rewario database reported 17 active card-design categories but no design records, no published designs and no customer-selectable physical print options. The new admin library can create and publish design records, but the physical print-options table still needs real supplier-confirmed specifications and options before physical orders can proceed. No seed designs, supplier specifications or fabricated artwork were inserted.

## Physical print supplier setup
- Extended the physical-card admin workspace so authorised staff can enter supplier-confirmed print specifications and priced print options.
- New specifications are stored as not production-ready. Supplier name, supplier reference and evidence reference/URL are recorded in metadata and the admin audit log.
- New print options are created as customer-hidden and temporarily unavailable. They cannot be made visible until the linked specification is active and production-ready, and the existing admin action gates are satisfied.
- The production-readiness action now checks that supplier evidence exists before allowing the readiness transition.
- The connected database currently has zero print specifications/options. No dimensions, supplier capabilities or prices were invented or inserted.
