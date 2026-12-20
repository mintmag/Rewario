# Stage 9.5.103 — Merchant catalogue import and stock onboarding

## Objective
Add an easy product catalogue centre to Partners & Merchants. Both customer-facing merchants and procurement suppliers/fulfilment partners can create product records manually; they can also reuse existing catalogues through store connections and bulk imports. Their visibility and product purposes are strictly different. This is a staged onboarding workflow, not automatic publication or voucher issuance.

## Participant roles and customer visibility

- **Customer-facing merchants:** verified merchants may have their approved store name, public business address/location and approved products shown to Rewario senders and recipients. Only fields explicitly marked public are exposed; private contact details, staff details, supplier costs and operational notes remain private.
- **Procurement suppliers / fulfilment partners:** their business identity, store name, address, contact details, supplier offer details, procurement costs and internal catalogue remain private. However, Rewario may select and publish products sourced from them as **Rewario Marketplace items**, with Rewario-controlled customer-facing product content, price, availability and fulfilment terms. The customer sees Rewario as the marketplace seller/curator—not the supplier's identity or store.
- **Service partners:** partner-supplied products or service offers may also appear as Rewario Marketplace items after Rewario review and publication approval. The partner profile, address, commercial terms and internal operational records remain private unless a distinct public-facing partner relationship is explicitly approved.
- Product visibility and source-business visibility are separate permissions. A supplier or partner product can be public while its source participant remains private.
- A business may hold more than one relationship only after separate role approval. Do not infer merchant visibility from supplier or partner status.
- Public APIs and search queries must use an explicit Rewario marketplace product projection, plus a separate customer-facing merchant profile projection. Never join or return raw supplier/provider identity, address, contact, offer-cost or internal catalogue fields in the public product response. RLS and server-side authorization must enforce the same boundary; hiding a field in the UI is insufficient.

## Manual listing and import experience

Merchants and approved suppliers/fulfilment partners can add products manually. Manual listing includes product name, category, description, images, variants, SKU, currency, price, stock/availability, lead time and fulfilment notes. The form must adapt to role: merchant-facing price and public listing fields for merchants; confidential procurement cost, supplier offer and internal stock/lead-time fields for suppliers. Supplier/partner products may be promoted into the Rewario Marketplace after Rewario product, pricing, availability, content-rights and fulfilment approval. Publication does not expose the source supplier/partner or convert them into a public merchant.


1. Choose manual product entry, Shopify, WooCommerce, CSV/XLSX upload, or an existing public shop URL for guided review.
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
Build on the existing supplier/product catalogue and inventory structures in migration 012; do not create a competing product catalogue. Migration 012 already separates suppliers, supplier members, canonical marketplace products, supplier product offers and supplier product submissions. Preserve this distinction. A supplier offer is an internal procurement record, not a public merchant listing. Customer-facing merchant store profiles and addresses must come from a separate merchant relationship and an explicit public projection with RLS enforcement. After exact schema/RLS review, add:
- merchant_catalogue_connections: owner and participant role, platform, external store identity, scopes, secret reference, status, sync and revocation timestamps; no raw credentials.
- Manual entry must use the same normalized staging/review pipeline as imported products; record `entry_method=manual` and actor identity.
- merchant_catalogue_import_batches: source, connection, import lifecycle, counts, warnings, actor, timestamps and idempotency key.
- merchant_catalogue_import_items: batch, external product/variant IDs, normalized candidate data, validation issues, selection/review status and source version/hash.
- merchant_catalogue_sync_events: provider event ID, event type, payload hash, processing state and timestamps.
- Use existing audit infrastructure where transactionally appropriate.

## Implemented in this stage
Added pure shared validation and selection helpers, including manual entry as a supported source and role-based visibility rules:
- Normalizes external product records to private staged state.
- Requires integer minor-unit prices, ISO-style currency codes, non-negative or unknown stock, and HTTPS product/image URLs.
- Detects duplicate source product IDs.
- Supports select-all and individual selection.
- Manual products enter the same staged review process.
- Merchant storefront/address visibility is separated from supplier/partner identity privacy. Supplier/partner-sourced products may be eligible for Rewario-branded public marketplace publication after Rewario approval, without exposing the source business.
- Publication eligibility requires item approval, merchant approval, verified fulfilment and known stock.
- Includes Deno regression tests.

This stage does not yet include a live connector, crawler, import API, database migration, merchant UI or stock-sync worker. URL validation explicitly does not claim SSRF safety. These are subsequent implementation stages.

## Release boundary
Run shared Deno type-check and regression tests. Do not apply migrations to live Supabase, collect merchant credentials, enable live sync, merge or deploy as part of this stage.
