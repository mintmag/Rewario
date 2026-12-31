# Stage 9.5.112 — Authenticated digital envelope catalogue delivery

## Implemented
- Added `list-digital-envelope-catalogue`, an authenticated sender-facing Edge Function.
- Requires a verified Rewario user JWT and applies a persistent per-user rate limit.
- Queries only active, published designs whose supported context includes `digital_gift`, within their availability window.
- Reuses the strict server-side catalogue adapter and renderer contract.
- Signs only validated active design assets, with a ten-minute expiry. Storage bucket/path values are never returned to the browser.
- A malformed design or an asset-signing failure excludes that design rather than exposing a partial or untrusted record.

## Schema dependency and release boundary
The catalogue endpoint previously failed closed because its two required tables did not exist. Migration `111_digital_envelope_catalogue_foundation.sql` now creates `digital_envelope_designs` and `digital_envelope_design_assets`, enables RLS without granting browser-role access, and provisions a private storage bucket restricted to PNG, JPEG and WebP assets. The Edge Functions use the service role and return only short-lived signed URLs.

No design or asset is seeded. Rewario Signature remains the sender's built-in default; optional catalogue designs appear only after approved artwork is uploaded and a design is published. This avoids inventing catalogue artwork or exposing arbitrary public storage.

## Integration status
The sender selector, optional design ID payload, server-side publication/availability checks, immutable envelope snapshot inside `digital_gifts.design_snapshot`, and recipient reveal signing are already present in the codebase. The envelope snapshot is separate from the existing card-design foreign key (`digital_gifts.design_id`), which continues to reference `gift_card_designs`.

The migration must be applied to the verified Rewario Supabase project before catalogue selection can return published designs. No payment or VTU provider is activated by this change.
