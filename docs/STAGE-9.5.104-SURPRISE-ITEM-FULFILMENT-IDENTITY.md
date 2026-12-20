# Stage 9.5.104 — Rewario Surprises item identity and fulfilment controls

## Objective

Prevent a paid physical Surprise item from being confused with another order's item or recipient. The identity is assigned to each `surprise_order_items` line, not merely to the order. Two products in one order therefore receive separate identities, as do identical products ordered for different recipients.

## Database changes

Migration `052_surprise_item_fulfilment_identity.sql` adds:

- `surprise_item_fulfilment_identities`: one permanent identity per Surprise line item.
- `item_reference`: a short, human-readable internal label in the `RWSI-YYMMDD-XXXXXXXX` format.
- `scan_identifier`: an opaque server-generated UUID suitable as a QR/barcode lookup key. It contains no recipient, address, sender, supplier, or product-price data and is not an authentication credential.
- `surprise_item_fulfilment_checkpoints`: append-only, staff-attributed events tied to the exact order and exact line item.
- Composite foreign keys prevent a checkpoint from attaching an item to a different order.
- Unique constraints prevent duplicate item identities and duplicate completion of the same checkpoint.
- Database validation enforces the sequence: payment verified → item availability confirmed → picked → packed → final package verified → handed to carrier → delivery confirmed.
- Legacy Surprise line items are backfilled with permanent identities.
- Identity and checkpoint rows cannot be updated or deleted; corrections must be recorded as new operational/audit events in a future extension.

## Physical operations

The same item reference should appear on internal picking paperwork and on a discreet internal item label. The QR/barcode should encode only the opaque scan identifier. Staff scan at each custody transition; the backend resolves the identity and displays only the order/item details that the authenticated staff member is permitted to access.

Before sealing a parcel, the packer must verify the item label against the intended order and recipient. Before carrier handoff, the system must require the final package verification checkpoint. Parcel and delivery workflows must continue to bind each parcel item to the same fulfilment/order item; this migration establishes the item-level identity and checkpoint foundation, not that full scanner UI.

## Security and integration boundary

- The identity and checkpoint tables have RLS enabled and no anon/authenticated table grants.
- Customer access to Surprise line items is column-scoped and exposed through the `surprise_order_items_customer` security-invoker view: customers can read their own public product-line details but cannot select supplier IDs, supplier offers, supplier-name snapshots, or internal fulfilment notes. The existing own-order RLS policy remains in force.
- Service-role access is intended only through trusted Edge Functions.
- Edge Functions must authenticate the staff user, verify role and assigned fulfilment scope, validate the scan, and pass the verified staff UUID. The database schema alone does not prove staff RBAC.
- Never put recipient contact details, delivery addresses, sender secrets, supplier identity, procurement prices, or customer payment information in a QR/barcode.
- A QR scan must never by itself authorise fulfilment, reveal customer data, or mark an item delivered.
- Customer order views must not expose internal scan identifiers, supplier fields, or procurement metadata.

## Validation

The full clean Supabase bootstrap workflow now runs `tests/sql/052_surprise_item_fulfilment_identity_smoke.sql`. It creates two separate recipient orders and checks unique identities, valid ordered checkpoints, rejection of cross-order item binding, rejection of skipped checkpoints, and duplicate checkpoint protection.

This migration is committed to the development branch only. It has not been applied to the user's live Supabase project. Staff scanning UI, authenticated Edge Function endpoints, staff RBAC enforcement, and physical label/QR printing remain integration work; do not describe them as live features yet.
