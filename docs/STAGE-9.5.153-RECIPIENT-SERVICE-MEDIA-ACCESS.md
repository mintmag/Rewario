# Stage 9.5.153 — Recipient playback access for physical and corporate gift media

## Scope
Added `recipient-service-media`, a recipient-facing Edge Function for voice/video attached to physical card orders and corporate gift batch items.

## Access controls
- Requires a high-entropy access token; only its SHA-256 hash is looked up.
- Accepts only active, unrevoked, unexpired grants scoped to `physical_surprise` or `corporate_gift` and recipient playback / physical-card QR purposes.
- Physical card playback is limited to paid, delivered card-only orders.
- Corporate playback is limited to sent, delivered or completed batch items whose campaign recipient has reached a sent/delivered/opened/redeemed/completed state. Cancelled or failed batches are denied.
- Finite grant use limits use a compare-and-set update so concurrent requests cannot exceed the configured maximum.
- Playback URLs are signed for ten minutes and returned only after the context and attachment checks pass.
- Access events are recorded against the grant and media asset.
- Only the expected physical-card or corporate attachment roles and media purposes are eligible.

## Important integration boundary
This endpoint does not issue recipient grants. A trusted physical-card QR/reveal or corporate recipient-verification workflow must first create a hashed, short-lived `media_access_grants` record after verifying the intended recipient. No client can create a grant through this endpoint. Until those grant-issuing journeys are implemented and connected, this playback endpoint remains an access-controlled backend capability and does not make recipient media playback available in the customer experience.

## Storage
Audio/video binaries remain in the private `rewario-gift-media-private` object-storage bucket. PostgreSQL stores metadata, ownership, consent, attachment and grant records only. The endpoint returns short-lived signed object URLs; it does not expose storage paths.

## Verification
- Added the endpoint to Supabase function configuration with JWT verification disabled because its own high-entropy recipient grant is the authentication credential.
- Added the endpoint to the shared Deno type-check workflow.
- No live migration, Edge Function deployment, provider activation, or production grant issuance was performed.
- CI results must be checked for the exact commit before claiming the type-check passed.
