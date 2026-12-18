# Stage 9.5.49 — Recipient Redemption Retry Safety

## Delivered
- Extracts currency formatting and major-to-minor-unit parsing into a pure browser module that can be regression-tested independently.
- Keeps monetary calculations in integer minor units using `BigInt`; user-entered amounts are never converted through floating-point arithmetic.
- Adds a deterministic SHA-256 fingerprint for a redemption request using the gift reference, option, amount and permitted detail fields.
- Persists only the fingerprint and generated idempotency key in tab-scoped session storage. The raw phone number and other request details are not persisted by this retry helper.
- Reuses the same idempotency key when a recipient retries an identical request after a timeout, connection loss or page reload.
- Generates a new key when the selected option, amount or details change, and clears the key after a confirmed successful response.
- Keeps the existing server-side idempotency and database reservation constraints authoritative. Client retry protection is supplementary, not a substitute for backend controls.

## Regression coverage
- Exact conversion for whole and fractional NGN amounts, including zero-decimal currencies.
- Invalid values, negative/zero values, scientific notation, leading zeros and excessive decimal precision.
- Large-value formatting without floating-point precision loss.
- Stable request fingerprints independent of detail key ordering.
- Retry-key reuse for identical requests and key rotation for changed request details.
- Graceful behavior when tab storage is unavailable.

## Security and activation boundary
- No reveal PIN, redemption secret or raw access token is stored by the retry helper.
- The temporary redemption access token remains in tab-scoped session storage under the existing short-lived session design.
- No provider fulfilment route, catalogue option, voucher supplier or partner integration is activated.
- No live Supabase migration or production deployment has been performed.
