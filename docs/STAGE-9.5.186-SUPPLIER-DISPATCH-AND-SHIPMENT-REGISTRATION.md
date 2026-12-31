# Stage 9.5.186 — Supplier dispatch and shipment registration

## Delivered
- Added a tenant-scoped supplier dispatch Edge Function.
- Added an atomic database transition for dispatching acknowledged quantities against a supplier's own Rewario procurement order.
- Validates active supplier membership, owner/manager or inventory-management authority, supplier activation, verification and signed agreement.
- Enforces optimistic concurrency using the current purchase-order update timestamp.
- Registers carrier, tracking reference, estimated arrival and optional dispatch note.
- Creates a shipment record and advances supplier order and line-item shipment quantities in one database transaction.
- Adds idempotency protection and a supplier activity event for the dispatch.
- Extends the supplier order read endpoint with shipment tracking records.
- Adds a responsive dispatch form to the private supplier workspace.

## Operational boundary
- Suppliers see only purchase orders addressed to their supplier account.
- This stage applies to Rewario Surprises supplier procurement, where Rewario coordinates the physical-card-plus-product delivery.
- Suppliers do not see recipient names, phone numbers, gift messages, reveal credentials or private customer details.
- Suppliers cannot mark an order received, pass quality inspection, settle an invoice or mark a Surprise delivered. Those remain Rewario-controlled.
- The dispatch action covers all currently acknowledged, unshipped quantities for the order. Partial shipment planning is not yet offered as a separate line-level action.

## Verification and release
- Added SQL smoke checks and Deno regression coverage.
- Added the new function to Supabase config and CI.
- No live migration, Edge Function deployment, production data change or PR merge was performed.
