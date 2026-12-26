# Stage 9.5.136 — Supplier agreement lifecycle and activation gates

## Implemented in the feature branch

- Added migration `072_supplier_agreement_lifecycle.sql`, adapted from the established merchant agreement controls but using separate supplier records, permissions, private Storage bucket and RPCs.
- Added private versioned supplier agreement records and idempotent upload sessions. Issued and signed PDFs are validated by file signature, SHA-256, size and PDF MIME; private download links expire after 60 seconds.
- Added separate permissions for agreement issuance/management, independent signature verification, supplier activation and termination. Super Admin is the only initially assigned role.
- Supplier agreement issuance is permitted only after supplier verification is approved and the supplier remains pending/inactive.
- Signed-copy intake records signatory name, title, email, signing date and explicit authority confirmation. The issuer or signed-copy uploader cannot independently verify the agreement.
- Activation requires verified supplier status, a current signed agreement with independent verification, an eligible supplier account state and separation from the issuer/uploader.
- Expiry blocks new activation and changes an active supplier to inactive. Termination records a reason and disables the supplier.
- Added supplier activity events for agreement issuance, signing verification, expiry, termination and supplier state transitions, alongside central administrator audit records.
- Added authenticated `admin-supplier-agreements` Edge Function and an agreement workspace under `/admin/suppliers/`.
- Added a SQL smoke test, 72-migration inventory checks, Supabase function registration and CI type/bootstrap coverage.

## Progressive pilot participation\n\nThe later Stage 9.5.243 policy adds a lightweight, supervised pilot acceptance route for private suppliers. Low-risk suppliers used for samples, quotations and controlled purchase orders do not universally need a full signed-PDF contract before pilot sourcing. A pilot acceptance records the reachable contact, consent channel, terms version and proportionate basic checks, and is marked `pilot_basic`. It does not grant supplier portal access or bypass Rewario's purchase-order, goods-receiving, quality, payment and customer privacy controls. Full signed-PDF agreements remain available for standard and higher-risk supplier relationships.\n\n## Verification status

The earlier 71-migration bootstrap exposed an ambiguous PL/pgSQL reference in the supplier checker RPC. It has been corrected by qualifying the case lookup. The latest 72-migration clean bootstrap and shared checks are queued; this stage is not marked CI-verified until they pass.

No production database migration, live Storage bucket creation, production Edge Function deployment or supplier activation has occurred.

## Remaining supplier work

1. Supplier team invitations, scoped identities and tenant-safe portal access.
2. Supplier offer submissions, quotation and procurement approval.
3. Purchase order controls, goods receiving and dispute workflow.
4. Product mapping, catalogue import, review and inventory synchronisation.
