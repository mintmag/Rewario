# Stage 9.5.85 — Read-only Digital Gifts Operations Queue

## Delivered
- Adds an authenticated, server-authorised GET endpoint for the administrative Digital Gifts queue.
- Requires the global `view_admin_dashboard` permission and applies persistent per-user/IP rate limiting.
- Supports bounded pagination (1–50 rows) and an allow-listed lifecycle status filter.
- Returns only gift reference, currency/value minor units, lifecycle status and operational timestamps.
- Uses `Cache-Control: no-store`; responses never include sender/recipient identity or contact details, message content, reveal PIN hashes, redemption-secret hashes, gift IDs, or payment-provider references.
- Adds no state-changing action, no migration and no production deployment.

## Security boundary
The endpoint uses a trusted server-side service-role client only after authenticating the caller and checking permission. The browser receives a deliberately narrow projection. Gift references are operational identifiers, not credentials. This queue does not reveal gifts or authorise redemption.

## Validation
The shared CI workflow type-checks the new Edge Function. Production remains untouched; the Digital Gifts service remains subject to the independent service-launch controls.
