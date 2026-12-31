# Stage 9.5.89 — Admin Physical Card Catalogue Manager

## Delivered contract

- Adds the dedicated `manage_physical_card_catalogue` permission. The migration grants it to the system `super_admin` role only; an individual can receive it later through the existing scoped user-permission mechanism.
- Adds a fail-closed production-readiness attestation to each physical print specification. Readiness requires an administrator, timestamp and a reason of at least 20 characters. Existing specifications remain unverified.
- Adds a private audit table for design publication, print-option visibility and production-readiness actions.
- Adds the authenticated `admin-physical-card-catalogue` Edge Function and a noindex administration screen.
- Catalogue writes are executed through a service-role-only SECURITY DEFINER RPC. The record change and its audit event commit in one database transaction.
- Publishing a design requires an active design, physical-surprise context and a preview asset.
- Enabling a customer print option requires an active NG/NGN option, valid availability dates, an active production-ready linked specification and at least one active published physical-card design.
- Customer-facing catalogue access remains through the narrow public catalogue Edge Function. Internal supplier/cost fields are not exposed by the admin API.

## Important boundaries

This manager does not invent or seed designs, dimensions, print capability, supplier records, prices or delivery fees. A readiness attestation must be based on actual provider confirmation. A visible print option is not a priced purchasable offer; the trusted quote and checkout workflow remains a separate dependency.

The manager is not a supplier/procurement portal and does not create orders, contact suppliers or initiate printing.

## Validation

The migration-chain smoke suite checks the permission grant, default-unverified specifications, readiness constraint, audit-table access boundaries and service-role-only mutation RPC. The Edge Function is included in Deno type checking and browser code in syntax checks.

No production Supabase migration or Edge Function deployment is performed by this stage. The migration and function must pass repository CI and be deployed through the separately guarded production release workflow.
