# Stage 9.5.74 — Rewario Surprises trusted pricing source audit

## Status

This stage verifies the existing database contracts required to resolve and persist a trusted card-only quote. It deliberately does not publish a quote endpoint or select prices by guesswork.

## Verified source tables

### Physical production choices

- `surprise_print_options` stores a print option's country, currency, base price, setup fee, additional-copy fee, active flag and availability window.
- `surprise_packaging_options` stores packaging base price, additional-material fee, supported order types, country/currency and availability window.
- `surprise_orders` already has `print_option_id`, `print_option_snapshot`, `packaging_option_id` and `packaging_option_snapshot` from migration 014.
- The current `create-surprise-order` request contract and Edge Function do not accept or persist print-option or packaging-option selections.
- Migration 015 defines `surprise_delivery_zones`, `surprise_delivery_options` and `surprise_delivery_zone_options`. A zone-option association controls availability and can add a zone fee adjustment. The current order intake does not resolve or persist a delivery zone/option.

### Generic pricing and quote records

Migration 021 defines:

- `pricing_categories` with service type.
- `pricing_rules` with country, state, city, currency, pricing method, validity, priority and active status.
- `pricing_components` with component type and calculation method.
- `pricing_rule_components` with amount/rate/configuration and active status.
- `price_quotes` with owner, service type, related surprise order, NGN totals, status, snapshot, calculation version, idempotency key and expiry.
- `price_quote_items` with quote/rule/component references and itemized amount fields.

The quote tables are already protected by RLS and expose customer read access only to the owning user; service-role writes are granted by the migration.

## Why quote resolution is not activated yet

1. The order intake does not capture the customer's print, packaging or delivery option choices. Silently selecting the first or lowest-priced option would make a financial decision on the customer's behalf.
2. The repository migrations inspected for this stage do not seed a Rewario Surprises pricing category/component/rule catalogue. The generic schema permits multiple pricing methods, but there is no confirmed Surprises component-code mapping or configured active rule set to resolve.
3. The print and packaging tables contain operational option prices, but the product has not yet established an approved accounting allocation between card price and printing fee. The delivery tables similarly require a selected, available zone-option pair.
4. The current quote schema supports persistence, but a trusted quote workflow still needs an atomic persistence boundary so a quote header, all quote lines and the matching order price snapshot cannot be left partially written.

## Mandatory fail-closed rules for the next implementation

- The customer must explicitly select supported print and packaging options; the server must re-read and validate them as active, available, NG/NGN options at quote time.
- The server must resolve a delivery zone from the order destination and require an active, available zone-option association. No match means no quote.
- Never accept monetary values, totals, tax, discount, fees, pricing-rule IDs or snapshots from the browser.
- Resolve only active, currently valid, location-compatible pricing records. Reject ambiguous equal-priority matches rather than choosing arbitrarily.
- Do not infer zero for missing service, other, tax or discount components. A zero amount must be explicitly configured and auditable.
- Unsupported calculation methods (including percentage, tiered, formula, distance-based or custom rules until their bases are specified and tested) must fail closed.
- Keep all values as integer NGN kobo. Do not mix product procurement or product subtotal into a `card_only` order.
- Bind every quote to the authenticated owner, exact `surprise_order_id`, `physical_surprises` service type and NGN currency. Enforce expiry, idempotency and draft/unpaid order state.
- Persist quote header, line items and order financial snapshot atomically. Payment must remain unavailable until quote acceptance and a later payment stage.

## Next implementation sequence

1. Extend the card-only order contract to collect explicit print, packaging and delivery selections, with server-side catalogue validation.
2. Establish and document the official Surprises component-code mapping and supported calculation bases.
3. Add controlled configuration/seed tooling for admin-managed prices; do not seed guessed commercial amounts.
4. Implement deterministic location/rule resolution and regression tests for missing, inactive, expired, ambiguous and unsupported configurations.
5. Add an atomic quote persistence RPC/migration and an authenticated quote endpoint with owner checks, idempotency and expiry.
6. Add quote acceptance as a separate state transition. Do not create a payment session in this stage.

## Verification boundary

This stage is repository/schema analysis only. It does not apply migrations to the connected Supabase project, insert live prices, deploy Edge Functions, create quotes, charge customers, or activate fulfilment providers.
