# Stage 9.5.130 — Merchant self-service store and listing submissions

## Delivered

- Added migration 068 with private idempotency records for merchant-portal store and retail listing submissions.
- Added tenant-scoped atomic RPCs for merchant store creation/update and retail listing creation/update. Every call derives the merchant from the authenticated user's active membership; callers cannot supply or change another merchant's tenant identity.
- Role permissions are separated: merchant owners and administrators can manage stores and listings; store managers can submit store locations/details; catalog managers can submit product listings; viewers remain read-only.
- New stores are created as pending. Store edits return the location to pending review and move previously published listings at that location back to under_review.
- New product listings are created as under_review. Listing edits return the listing to under_review. Merchant users cannot approve, publish, suspend or close stores/listings.
- Listings can reference only published Rewario Marketplace products and active stores belonging to the same merchant. Retail price is stored in NGN minor units; availability, delivery/collection fulfilment and gift-redemption eligibility are validated server-side.
- Gift redemption can be enabled only where the canonical Rewario product is gift-eligible. Product and supplier identities remain controlled by Rewario's marketplace catalogue; merchant submissions cannot create arbitrary public products.
- Create operations use UUID idempotency keys and canonical SHA-256 payload hashes. Update operations use expected_updated_at checks to prevent stale overwrites. Store-before-listing row-lock ordering is consistent to reduce deadlock risk.
- Every merchant submission/update appends an immutable merchant activity event. Direct browser writes and direct service-role writes to store/listing tables remain revoked; only permission-checked Edge Functions can invoke service-role-only SECURITY DEFINER RPCs with empty search_path.
- Added store create/edit and product listing create/edit forms to the merchant partner portal. Available products and Nigerian location options are fetched through authenticated tenant-scoped APIs.

## Boundaries and remaining work

- Rewario staff still approve stores and publish listings through the separate governance workspace. Merchant portal actions only submit changes for review.
- Merchant listing prices and availability are merchant-confirmed snapshots, not live POS inventory. Customer visibility expires after the 24-hour freshness window and requires a fresh confirmation.
- No CSV upload, catalogue website/feed importer, scheduled product sync, live stock integration, variant management, order checkout, settlement or delivery dispatch is included yet.
- No merchant data or catalogue listings are seeded, and no production migration or deployment was performed.

## Verification

The 68-migration clean bootstrap, Stage 9.5.130 SQL smoke test and production release smoke contract passed in CI run 50678272797. Shared Edge Function type checks and browser JavaScript syntax checks passed in run 50678277664. Database/storage, recipient notification and SEO checks also passed in runs 50678277586, 50678277569 and 50678277570. No production migration or deployment was performed.
