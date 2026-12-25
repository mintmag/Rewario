# Stage 9.5.131 — Private supplier onboarding and governance foundation

## Delivered

- Added migration 069 with private supplier verification cases, idempotent onboarding requests and append-only supplier activity events.
- Added separate manage_suppliers and review_suppliers permissions. Both are Super Admin-only by default; they can be delegated through the existing scoped permission system.
- Added the authenticated supplier governance register endpoint and admin workspace at /admin/suppliers/.
- Added an allow-listed supplier onboarding form for legal business name, trading name, business type, country code, business email, business phone, HTTPS website and business address. Registration numbers, tax identifiers, bank details and identity documents are not collected in this initial form.
- Supplier creation is atomic and idempotent. Each record starts with supplier_status = pending, verification_status = pending and agreement_status = not_signed; an open private verification case is created in the same transaction.
- The supplier register exposes only the fields needed for governance: supplier reference, legal/trading name, business type, country, verification/agreement/status and case summary. It does not return tax identifiers, registration numbers, business contacts, private addresses, internal notes, commission terms or procurement costs.
- Added central admin activity logging and immutable supplier activity events for supplier creation and verification-case opening.
- Enabled RLS on the new tables, revoked direct browser access, and restricted direct service-role writes to suppliers, supplier members, supplier offers, supplier product submissions and supplier price history. These records are now read-only through direct service-role table access; future mutations must use tenant-checked atomic RPCs.
- Supplier identity remains separate from the public merchant network. A supplier record does not create a customer-visible merchant, store or redemption location.

## Boundaries and remaining work

- This stage does not verify, contract, activate or invite a supplier. The supplier remains pending until separate evidence review, verification decision and agreement stages are completed.
- No supplier member accounts, portal access, offers, product submissions, catalogue imports or stock synchronisation are enabled yet.
- No supplier records were seeded and no production migration, deployment or live supplier onboarding was performed.

## Verification

The 69-migration clean bootstrap, Stage 9.5.131 supplier onboarding SQL smoke test, Edge Function type checks and browser JavaScript syntax checks are registered in CI. This stage is not considered verified until the latest CI run passes.
