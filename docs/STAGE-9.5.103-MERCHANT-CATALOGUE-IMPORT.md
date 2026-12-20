# Stage 9.5.103 — Merchant catalogue import and stock onboarding

## Objective
Add an easy product-import centre to Partners & Merchants so a merchant can reuse products and stock already maintained on an existing store. This is a staged onboarding workflow, not automatic publication or voucher issuance.

## Merchant experience
1. Choose Shopify, WooCommerce, CSV/XLSX upload, or an existing public shop URL for guided review.
2. Preview detected products, images, descriptions, variants, SKUs, prices, currencies and stock quantities.
3. Search/filter, select individual products, select categories, or Select all; bulk deselect is available.
4. Map source fields and fix missing prices, unknown stock, duplicate IDs, invalid images, unsupported variants and category mismatches.
5. Import selected products into a private staging catalogue. Merchant edits and confirms ownership/rights to supplied product copy and images.
6. Submit for review. Merchant approval, product approval and fulfilment/redemption verification are separate gates before publication.
7. Keep connected API stores synchronised through verified webhooks and scheduled reconciliation. CSV and URL-review imports do not promise live sync.

## Source strategy
- Shopify: official OAuth/API connector, then webhooks and reconciliation.
- WooCommerce: official REST API with least-privilege, revocable credentials, then webhooks and reconciliation.
- CSV/XLSX: documented Rewario template and manual re-import.
- Public URL: guided review and only structured feeds or authorised access where safe. Do not promise universal scraping.
- Other platforms: add adapters after platform/API and security review.

Never ask merchants for their store passwords or unrestricted admin credentials in ordinary forms. Store connector secrets only in the approved secret-management boundary, never in browser storage, product rows, logs or audit metadata.

## Security and reliability
- A URL validator is not SSRF protection or proof of domain ownership. Any server-side fetcher must enforce DNS/IP checks at connection time, redirect re-validation, egress restrictions, response-size/time limits, MIME allow-lists and DNS-rebinding protection. Do not fetch arbitrary URLs from privileged Edge Functions until implemented and tested.
- Prefer official APIs and merchant-authorised exports. Respect platform terms and copyright.
- Never execute imported HTML, scripts or SVG. Sanitize descriptions and rehost approved images through a controlled MIME/malware-checking pipeline.
- Store money in integer minor units (NGN in kobo). Preserve unknown stock as unknown, not zero or unlimited.
- Import must never change Rewario Credit, gift balances, payment state or redemption ledgers.
- Imported products are not automatically redeemable vouchers. Verify merchant agreement, fulfilment, stock reservation and operational approval separately.
- Prevent overselling with atomic stock reservation/release rules in a later inventory stage; imported quantity is not a reservation.
- Enforce merchant membership and scoped roles on every read/write. Audit imports, edits, approvals, sync events and overrides.

## Canonical data model proposal
Build on the existing supplier/product catalogue and inventory structures in migration 012; do not create a competing product catalogue. After exact schema/RLS review, add:
- merchant_catalogue_connections: owner, platform, external store identity, scopes, secret reference, status, sync and revocation timestamps; no raw credentials.
- merchant_catalogue_import_batches: source, connection, import lifecycle, counts, warnings, actor, timestamps and idempotency key.
- merchant_catalogue_import_items: batch, external product/variant IDs, normalized candidate data, validation issues, selection/review status and source version/hash.
- merchant_catalogue_sync_events: provider event ID, event type, payload hash, processing state and timestamps.
- Use existing audit infrastructure where transactionally appropriate.

## Implemented in this stage
Added pure shared validation and selection helpers:
- Normalizes external product records to private staged state.
- Requires integer minor-unit prices, ISO-style currency codes, non-negative or unknown stock, and HTTPS product/image URLs.
- Detects duplicate source product IDs.
- Supports select-all and individual selection.
- Publication eligibility requires item approval, merchant approval, verified fulfilment and known stock.
- Includes Deno regression tests.

This stage does not yet include a live connector, crawler, import API, database migration, merchant UI or stock-sync worker. URL validation explicitly does not claim SSRF safety. These are subsequent implementation stages.

## Release boundary
Run shared Deno type-check and regression tests. Do not apply migrations to live Supabase, collect merchant credentials, enable live sync, merge or deploy as part of this stage.
