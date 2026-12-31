# Stage 9.5.148 — Supplier purchase-order visibility

## Delivered

- Added `supplier-procurement-orders`, a JWT-protected read-only Edge Function.
- Enforced active supplier membership for the signed-in user and the selected supplier tenant.
- Enforced supplier eligibility: active account, verified business and signed agreement.
- Restricted every order query to the authorised supplier ID.
- Added a supplier portal purchase-order list with a manual refresh action.
- Displayed procurement reference, supplier reference, status, currency, lifecycle dates and item-level product/variant snapshots, SKU, ordered/acknowledged/shipped quantities and agreed costs.
- Added responsive styling and registered the function in Supabase configuration.

## Data protection

The response excludes customer identity, recipient address snapshots, supplier contact snapshots, internal metadata and Rewario internal notes. It does not permit direct browser table access or any procurement state mutation.

## Not enabled in this stage

Supplier acknowledgement, order confirmation, dispatch updates, invoice submission, claims, receiving, quality inspection and settlement remain separate workflows. Each requires a server-side transactional operation, supplier capability checks, idempotency and audit records.

## Migration and deployment boundary

No schema migration was added. The implementation reuses the existing procurement tables from migration 015. No live Supabase migration, Edge Function deployment, provider activation or PR merge was performed.
