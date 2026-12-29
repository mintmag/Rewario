# Rewario Transaction PIN Foundation — Stage 1

## Scope

This stage establishes a private transaction PIN credential, secure setup/change endpoint, recent-authentication requirement, persistent failed-attempt tracking and security audit events.

It now includes a second-stage, transaction-bound authorisation path for the existing server-side VTU reservation. It does **not** enable the customer purchase UI, gift checkout from Rewario Credit, utility payments or live VTU fulfilment. No purchase service should be enabled by these changes alone.

## Security model

- PIN is separate from the Rewario account password.
- PIN must be six numeric digits and common repeated/sequential values are rejected.
- The PIN is never stored in plaintext and never returned to the browser.
- Edge Function derives a PBKDF2-HMAC-SHA-256 credential using a per-user random 128-bit salt, 310,000 iterations and a server-only pepper.
- Database tables have RLS enabled and no client-role access. Only service-role Edge Function code can read or write credentials.
- Setup and change require a verified Supabase JWT with an `auth_time` no older than five minutes.
- Changing a PIN also requires the current PIN.
- Five failed PIN checks trigger a 15-minute lockout. The persistent database counter is row-locked to prevent parallel requests from bypassing the counter.
- PIN lifecycle events are recorded without PIN values, hashes, salts or secrets.

## Required Edge Function secret

Set `TRANSACTION_PIN_PEPPER` in Supabase Edge Function Secrets before allowing PIN setup or change.

Generate a high-entropy value locally, for example:

```sh
openssl rand -hex 32
```

Store the generated value directly in Supabase Edge Function Secrets. Do not commit it to GitHub, put it in `js/runtime-config.js`, or share it in chat. Keep the same pepper across Edge Function instances. A pepper rotation requires a planned credential migration/re-enrolment procedure; do not rotate it casually.

## Endpoint

`POST /functions/v1/manage-transaction-pin`

All requests require a verified Rewario user JWT.

### Read status

```json
{ "action": "status" }
```

Returns only whether a PIN is configured, credential version and update timestamp. It never returns credential material.

### First-time setup

Requires recent authentication (five minutes maximum):

```json
{
  "action": "setup",
  "new_pin": "six-digit-value",
  "confirm_pin": "same-six-digit-value"
}
```

### Change PIN

Requires recent authentication and the current PIN:

```json
{
  "action": "change",
  "current_pin": "existing-six-digit-value",
  "new_pin": "new-six-digit-value",
  "confirm_pin": "same-new-six-digit-value"
}
```

Do not include PINs in URLs, analytics, logs, crash reports or client-side persistent storage. The browser UI must clear PIN inputs after every response.

## Stage 2: transaction-bound VTU approval

- `POST /functions/v1/authorize-transaction` requires a verified Rewario JWT and the customer's transaction PIN.
- The endpoint normalises the Nigerian recipient number, validates the airtime/data request, and rechecks a data bundle against the current provider catalogue.
- It creates a canonical SHA-256 fingerprint bound to the authenticated user, service type, network, recipient, exact amount, product code and NGN currency.
- It issues a cryptographically random 256-bit bearer token. Only its SHA-256 hash is stored in the private `transaction_spend_authorizations` table.
- The approval expires after five minutes and is one-use. It is consumed inside `reserve_authorized_vtu_purchase`, in the same PostgreSQL transaction as the existing Rewario Credit debit/reservation.
- A retry using the same idempotency key and exact same purchase can recover the already-created transaction after a lost HTTP response. It cannot authorise a different purchase.
- PIN failure uses the existing persistent five-attempt / 15-minute lockout controls.
- `vtu-purchase` now rejects requests without a valid authorisation token and calls the atomic authorised reservation RPC.

The VTU browser page remains in preview mode and does not yet call these purchase endpoints. This is a server-side enforcement layer, not a declaration that airtime/data purchases are live.

## Remaining work before customer use

1. Add the PIN prompt and secure in-memory token handoff to the eventual airtime/data checkout UI, only when service launch is approved.
2. Extend the same transaction authorisation to Rewario Credit-funded gift checkout and final marketplace item-plus-gift reservation; current product-specific gifting is deliberately unavailable and gift funding currently uses external payment gateways.
3. Add the equivalent shared server-side gate to bill payments when their debit/reservation path is implemented.
4. Implement transaction-bound WebAuthn passkey approval. Ordinary Supabase passkey sign-in is not transaction approval and must not be treated as such.
5. Implement approved Rewario Credit top-up, insufficient-balance routing, preserved checkout drafts and a fresh authorisation after returning from deposit. Current wallet top-up remains disabled.
6. Implement marketplace product-to-gift attachment, trusted pricing, partner inventory reservation and atomic final checkout.
7. Run concurrency, replay, rate-limit, lockout, cross-user, expired-token and provider-uncertainty tests.

The customer Account Profile screen now exposes PIN setup/change/status. The UI depends on this Edge Function and migration being deployed together and on the server-only pepper being configured. It is not yet live on production.

## Release status

The migration and Edge Function are proposed in a draft pull request. Do not apply the migration to production, add the pepper to production, or enable spending until the pull request is reviewed, CI passes, and the complete spend authorisation flow is implemented and approved.
