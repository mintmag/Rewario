# Stage 9.5.86 — Read-only Rewario Surprises Operations Queue

## Delivered
- Authenticated, read-only GET endpoint for Nigeria Rewario Surprises orders.
- Global server-side `view_admin_dashboard` permission and persistent per-user/IP rate limiting.
- Bounded pagination plus allow-listed order and payment status filters.
- Returns order reference/type, lifecycle/payment statuses, NGN financial snapshots and operational timestamps.

## Data minimisation
The endpoint deliberately excludes sender and recipient user IDs, recipient name/phone/email/WhatsApp, delivery address and instructions, card message, sender notes, internal admin notes, cancellation/refund reasons, payment transaction IDs/provider references, supplier/offer identifiers and voice/video metadata. It does not return order item rows or supplier data.

## Scope
Read-only only. No lifecycle mutation, procurement purchase, courier assignment, refund, cancellation, migration, production deployment or service activation is included. Supplier, staff, courier and rider access require separately scoped APIs and role checks; this queue is for global administrators only.
