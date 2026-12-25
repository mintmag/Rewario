# Stage 9.5.112 — Authenticated digital envelope catalogue delivery

## Implemented

- Added `list-digital-envelope-catalogue`, an authenticated sender-facing Edge Function.
- Requires a verified Rewario user JWT and applies a persistent per-user rate limit.
- Queries only active, published designs whose supported context includes `digital_gift`, within their availability window.
- Reuses the strict server-side catalogue adapter and renderer contract.
- Signs only validated active design assets, with a ten-minute expiry. Storage bucket/path values are never returned to the browser.
- A malformed design or asset-signing failure excludes that design rather than exposing a partial or untrusted record.
- Added explicit JWT verification configuration and Edge Function type-checking to shared CI.

## Important integration boundary

The catalogue tables `digital_envelope_designs` and `digital_envelope_design_assets` are specified in Stage 9.5.79 but do not yet exist in the verified migration chain. The endpoint therefore fails closed with a service-unavailable response until the schema is generated and applied in a correctly identified local/production workflow. It does not silently fall back to public storage or an arbitrary design.

This stage does not yet add the sender's envelope selector, live envelope preview, atomic envelope/card snapshots in `create-gift`, or the recipient's animated envelope opening. Those require the catalogue schema and gift snapshot migration first.

## Release boundary

No migration was fabricated, no remote database was modified, no storage bucket or public storage policy was created, and no deployment or provider activation was performed. The feature remains incomplete until schema migration, local migration tests, sender UI integration, create-gift atomic persistence and recipient reveal integration are completed.
