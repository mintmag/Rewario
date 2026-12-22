# Stage 9.5.183 — Merchant and supplier workspaces

## Merchant workspace
- Added a private, authenticated merchant portal at `/merchant/`.
- Loads only memberships returned for the signed-in user by the merchant portal access endpoint.
- Supports secure invitation acceptance.
- Displays merchant account status, authorised store locations and submitted product listings.
- Loads active Nigerian states, city options and published marketplace products from the server-side submission options endpoint.
- Permitted store managers can submit new store locations and propose edits to existing stores; permitted catalogue managers can submit new product listings and propose price/availability/fulfilment edits.
- Every store/listing creation carries a fresh idempotency key. Updates use expected timestamps to detect concurrent changes. Submissions remain pending Rewario review; the portal cannot approve or publish its own changes.
- Uses text-only DOM rendering and no browser-side privileged credentials.

## Supplier workspace
- Added a private, authenticated supplier portal at `/supplier/`.
- Supports secure invitation acceptance and account selection for active memberships.
- Displays supplier verification/agreement/account status and supplier-scoped procurement orders with ordered, acknowledged and shipped quantities.
- The current supplier procurement API is read-only; the portal does not fabricate acknowledgement, shipment or delivery actions that are not yet supported by an audited server workflow.

## Verification
- Added regression tests for private-page metadata, expected server endpoints, idempotent merchant submissions and safe DOM rendering.
- Added both portal directories and regression tests to the shared workflow's JavaScript syntax and Deno test checks.
- No database migration, deployment, provider activation or public customer-facing supplier information is introduced by this stage.
