# Stage 9.5.50 — Authenticated Sender Gift History

## Delivered
- Adds an authenticated `list-sent-gifts` Edge Function for the sender's own digital-gift history.
- Derives the sender identity from a verified Supabase Auth session; the endpoint accepts no user ID from the browser.
- Queries through the service-role client only after authentication and always constrains results to the verified `sender_user_id`.
- Uses a strict lifecycle-status allowlist, bounded pagination, stable newest-first ordering and a persistent per-user rate limit.
- Returns only the minimum history fields needed by the customer dashboard: gift reference, status, original and currently available value, currency, optional recipient display name and lifecycle timestamps.
- Never returns reveal PIN hashes, redemption-secret hashes, credential outbox data, recipient contact details, internal user IDs or payment-provider secrets.
- Adds a responsive sender history panel to the authenticated customer dashboard, with lifecycle filtering and load-more pagination.
- Labels the displayed remaining amount as available value so reserved redemption value is not presented as spendable.

## Security and privacy
- Supabase JWT verification is explicitly enabled for the endpoint.
- The browser cannot choose or override the sender identity.
- All returned text is rendered as text, not HTML.
- The endpoint uses no public/anonymous access and no recipient credentials.
- The existing account-free recipient reveal and redemption flows remain separate from sender authentication.

## Verification and activation boundary
- Deno tests cover strict pagination, lifecycle filters and rejection of unsupported query parameters.
- Shared CI type-checks the endpoint and runs its regression tests.
- No live Supabase migration, production deployment or provider activation is required for this read-only history feature.
