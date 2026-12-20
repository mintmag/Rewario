# Stage 9.5.128 — Merchant store registration and retail listing governance

## Delivered

- Added migration 066 with idempotent store-registration and retail-listing request records.
- Added separate permissions for store maintenance, store approval, listing maintenance and listing publication decisions. Marketplace Managers receive maintenance permissions; Super Admin receives all four by default and may delegate approval permissions.
- Store registration is allowed only for a merchant that is active, independently verified and has a signed agreement. The store must reference an active Nigerian city and is created in pending status.
- Store edits are audited and return an active store to pending review. Published listings at that store are returned to review because a changed location can affect fulfilment.
- Store approval, rejection, suspension and closure are separate audited state transitions. Suspending or closing a store also suspends its published listings.
- Retail listing creation is restricted to an active store and canonical published Rewario Marketplace product. Prices are NGN minor units, availability and fulfilment modes are allow-listed, and gift redemption is permitted only where the canonical product is gift-eligible.
- New and updated listings enter under_review; publication requires an active store, active verified merchant, signed agreement, currently published eligible Rewario product, valid NGN price and fresh price/availability timestamps (24-hour freshness window).
- Listing rejection, suspension and archive actions are separately audited. Customer marketplace exposure continues to use the customer-safe endpoint, which returns only approved verified merchant/store/listing information.
- Revoked direct service-role INSERT/UPDATE/DELETE privileges on merchant stores and retail listings. Mutations use SECURITY DEFINER atomic RPCs with fixed empty search_path, service-role-only EXECUTE, server-side permission checks and append-only admin audit events.
- Added authenticated admin API and responsive workspace at /admin/merchant-stores/ for store registration, Nigerian city selection, listing creation and review actions.
- Added SQL smoke coverage for RLS, direct client access denial, service-role write denial, atomic RPC grants, fixed search paths and role permission registration.

## Boundaries and remaining work

- No real merchant, store, price or inventory records are seeded. The workspace remains empty until Rewario completes real merchant verification and agreement activation and authorised staff register stores.
- No merchant self-service portal, catalogue CSV/feed import, inventory synchronisation, stock reservation, geospatial distance ranking, checkout/order/payment, settlement or courier dispatch is included in this stage.
- Listing prices and availability are staff-entered confirmations, not live merchant POS/inventory data. Listings expire from customer exposure when the 24-hour freshness window ends and must be rechecked before republishing.
- No production migration, Vercel deployment or provider activation was performed.

## Verification

The corrected 66-migration clean bootstrap, Stage 9.5.128 SQL smoke test and production release smoke contract passed in CI run 50674524275. Shared Edge Function type checks, browser JavaScript syntax checks, database/storage tests, recipient notification controls and SEO checks also passed. No production migration or deployment was performed.
