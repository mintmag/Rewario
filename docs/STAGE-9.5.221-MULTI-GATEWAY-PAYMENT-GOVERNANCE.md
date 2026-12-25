# Stage 9.5.221 — Multi-Gateway Payment Governance and Primary Routing

## Product outcome

Rewario now has an administrative foundation for registering additional payment gateway routes and choosing which supported gateway is primary. Primary routing is scoped independently by country, currency and payment method (for example NG / NGN / card).

## Admin workspace

Open **Administration → Payment gateways** at `/admin/payments/`.

A user needs the existing `manage_payment_integrations` permission (Super Admin already has platform-wide authority). The workspace can:

- View registered gateways and country/currency/payment-method routes.
- Register a gateway route with a provider code, display name, country, currency, payment method and the name of its Supabase secret.
- Enable or disable a route after its reviewed server-side adapter and secret are available.
- Switch any enabled, healthy, adapter-backed route to primary for its country/currency/payment method.
- View whether a route's secret is configured without revealing the secret name or value.

Newly registered routes always start disabled and non-primary. Registration does not install executable gateway code.

## Checkout behaviour

When the customer does not explicitly select a gateway, gift checkout resolves the enabled primary route from `payment_provider_configs`. An explicit selection can use an enabled secondary route. The provider and configuration are stored on the payment reservation; retries continue with that original assignment even if an administrator later changes the primary route.

The current executable adapter registry contains Paystack and Flutterwave. Adding a new provider to the database is not enough to accept payments: its reviewed server-side adapter must be implemented and registered, amount/currency/reference verification and checkout URL validation must be added, and its webhook/settlement path must be tested. Only then will the admin workspace permit activation or primary selection.

## Security and controls

- Provider secret values are never stored in PostgreSQL or returned to browsers. Only a secret environment-variable name is stored.
- The admin endpoint requires the existing `manage_payment_integrations` permission and rate limiting.
- SQL functions are service-role-only, use an empty search path and perform atomic changes.
- Route enablement and primary switching require an available adapter and configured server secret.
- The primary route cannot be disabled until another route has been made primary.
- Every registration, enablement, disablement and primary switch writes an append-only audit event with actor, route, reason and request ID.
- Existing payment transactions keep their original gateway; switching the primary affects new payment reservations only.
- No automatic failover is introduced. An uncertain payment is reconciled with its original provider rather than silently charged through another provider.

## Implemented files

- `supabase/functions/_shared/payment-routing.ts` — provider-neutral routing policy.
- `supabase/functions/_shared/payment-adapter-registry.ts` — explicit reviewed adapter registry.
- `supabase/functions/admin-payment-providers/index.ts` — permission-protected registry and route management API.
- `admin/payments/` — responsive gateway management workspace.
- `supabase/migrations/098_payment_gateway_management.sql` — audited, atomic route controls and future gateway route registration.
- `tests/sql/098_payment_gateway_management_smoke.sql` and regression tests.

## Release boundary

This is committed to the Rewario architecture branch. CI must complete before the migration is considered validated. Migration 098 has not been applied to the live Supabase project, the admin Edge Function has not been deployed, and no new gateway has been activated.
