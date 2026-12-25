# Stage 9.5.137 — Supplier portal invitations and tenant-safe team access

## Implemented on the development branch

- Added a dedicated supplier invitation register with expiring, single-use invitations. Only SHA-256 token hashes are persisted; raw tokens are returned once.
- Rewario staff can invite only the initial supplier owner, and only after the supplier is verified, has a current signed agreement and is active.
- Invitation acceptance requires an authenticated account with a confirmed email that exactly matches the invited address.
- Supplier owners and explicitly authorised team managers can invite only roles within their permitted hierarchy. A second active owner is prevented by both database constraints and transactional checks.
- Added independent capability flags for product, inventory, pricing and team administration.
- Added supplier-tenant activity events for invitations and membership acceptance/revocation. Membership and invitation tables remain RLS-enabled and inaccessible to browser roles; service-role table writes remain revoked and all lifecycle writes pass through security-definer atomic RPCs.
- Added authenticated Edge Functions for Rewario invitation administration and supplier portal access/acceptance, with rate limits and tenant membership checks.
- Added a private, noindex supplier portal with invitation acceptance, supplier account selection, account state and team management. Supplier approval, activation, customer data, procurement cost and product publication remain outside supplier authority.
- Added the initial supplier-owner invitation workspace to Rewario supplier administration.
- Registered both Edge Functions and added SQL smoke, clean-bootstrap and shared type/syntax checks.

## Verification

The migration, SQL smoke test and Edge Function/browser code have been committed to the feature branch. They are awaiting the new isolated CI bootstrap and shared checks. This stage is not marked CI-verified until those runs pass.

## Next stage

1. Supplier offer submission and quotation lifecycle.
2. Rewario procurement review and approval, including maker-checker controls.
3. Purchase order creation, supplier acknowledgement and controlled amendments.
4. Goods receiving, quantity/quality checks, disputes and immutable receiving history.
5. Supplier catalogue/product submission and import/synchronisation.

## Release boundary

No live Supabase migration, production Edge Function deployment, supplier activation, external provider activation, PR merge or Vercel production deployment has occurred.
