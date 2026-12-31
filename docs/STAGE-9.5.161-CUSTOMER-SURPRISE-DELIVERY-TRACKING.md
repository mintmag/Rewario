# Stage 9.5.161 — Customer Surprise delivery tracking page

## Customer experience
- Added a private, signed-in customer page for tracking physical Surprise orders.
- Customers can choose any of their own card orders and view its current order/fulfilment state.
- Displays parcel references, carrier details, safe HTTPS carrier tracking links, estimated delivery information and chronological delivery events.
- Includes empty states for orders that have not reached fulfilment or have no carrier events yet.
- Added links from the customer dashboard and the physical Surprises page.

## Privacy and access
- The page is noindex/nofollow/noarchive.
- The browser service verifies the current Supabase user and filters orders by the authenticated sender ID.
- Database RLS policies additionally restrict fulfilment, parcel and tracking-event reads to the order sender.
- Customer queries select only public tracking and status fields; they do not select internal procurement notes, private recipient snapshots, delivery-agent contact details or proof-of-delivery evidence.
- Carrier URLs are displayed only when they use HTTPS.

## Validation
- Route-loading regression coverage checks private indexing, isolated route entry point and authenticated tracking service.
- Browser JavaScript syntax is covered by shared CI.
- Live tracking requires the Rewario Supabase publishable key and deployed schema; no production deployment was performed.
