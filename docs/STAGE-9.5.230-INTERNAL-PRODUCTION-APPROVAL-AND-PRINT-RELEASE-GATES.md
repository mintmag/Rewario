# Stage 9.5.230 — Internal Production Approval and Print Release Gates

## Implemented
- Added independent internal production approval after sender approval.
- Dedicated `approve_physical_card_production` permission is granted to Super Admin and Fulfilment Manager roles; delegated global permission is supported.
- The approval RPC rechecks permission inside the database, locks the order/job/revision and checks paid order, physical card inclusion, sender ownership, sender approval, exact latest revision number and SHA-256 digest.
- Requires active print option, non-paused stock, active production-ready specification, matching option/specification and current availability window.
- The sender cannot approve their own production job.
- Approval or rejection is append-only audited and stored separately from sender review.
- Approval changes the job to `approved`; it does not queue, print or dispatch it.

## Release boundary
The review SVG remains a review artefact, not a print-production file. Stage 9.5.231 must create a separate production-artwork pipeline and enforce approved content hash before any queue/dispatch. The canonical 5:7 card ratio and real recipient card-emergence sequence remain unchanged.

## Deployment
Migration 100 and the Edge Function are code-only. Hosted migration/deployment and Deno/database tests remain outstanding.
