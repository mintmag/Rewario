# Stage 9.5.51 — Scoped Gift Redemption Administration and Actor Audit

## Delivered
- Adds a dedicated `manage_gift_redemptions` permission to the Rewario permission catalogue.
- Assigns the permission to the Super Admin and Fulfilment Manager role definitions; no user receives a new role assignment from this migration.
- Adds a country-code snapshot to each redemption order, derived by the database from its selected redemption option.
- Prevents the order country scope from being overwritten directly during later updates.
- Records the verified administrative actor on successful fulfilment and on failed/cancelled release operations.
- Extends gift event history so administrative fulfilment and release actions are distinguishable from trusted background-worker actions.
- Keeps fulfilment and release RPCs restricted to the Supabase service role; they are not directly callable by anonymous or authenticated browser roles.
- Preserves existing two-argument fulfilment and three-argument release call patterns through default actor parameters, while allowing trusted backend operations to pass the verified actor ID.

## Database guarantees
- Existing orders receive the Nigeria default country scope; new orders snapshot the selected option's country.
- The country snapshot trigger re-derives the value on insert and on attempts to change either the option or country code.
- `fulfilled_by` and `released_by` reference Auth users and become NULL if an actor account is removed.
- The migration is safe to apply repeatedly.
- No administrative user is promoted, and no Super Admin account is created.

## Regression coverage
- Applies migration 047 twice in PostgreSQL CI.
- Verifies role-permission mappings and service-role-only RPC grants.
- Verifies country scope cannot be spoofed by changing the stored country code.
- Exercises actor-aware fulfilment and release, checking both order actor columns and gift-event audit metadata.

## Activation boundary
- This migration establishes the permission and database audit foundation only.
- It does not activate a provider, create a merchant fulfilment integration, or expose an administrative endpoint.
- No live Supabase migration or production deployment has been performed.
