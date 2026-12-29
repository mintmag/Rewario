# Rewario Transaction PIN Foundation — Stage 1

## Scope

This stage establishes a private transaction PIN credential, secure setup/change endpoint, recent-authentication requirement, persistent failed-attempt tracking and security audit events.

It does **not** yet authorise or debit gifts, airtime, data or utility transactions. No purchase path should be enabled by this stage alone.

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

## Remaining work before customer use

1. Add transaction-bound, one-time spend authorisations tied to exact transaction details.
2. Consume authorisation atomically with wallet debits/reservations.
3. Integrate the shared spend gate into final gift checkout, VTU and future bills.
4. Implement transaction-bound WebAuthn passkey authorisation; ordinary passkey login alone is not transaction approval.
5. Implement and test insufficient-balance draft preservation, verified deposit return and fresh approval.
6. Implement the approved Rewario Credit top-up flow; the current wallet is read-only and top-up is disabled.
7. Complete marketplace product-to-gift attachment, pricing and reservation; the current product-specific gifting endpoint is deliberately unavailable.
8. Run concurrency, replay, rate-limit, lockout, cross-user and full financial regression tests.

The customer Account Profile screen now exposes PIN setup/change/status. The UI depends on this Edge Function and migration being deployed together and on the server-only pepper being configured. It is not yet live on production.

## Release status

The migration and Edge Function are proposed in a draft pull request. Do not apply the migration to production, add the pepper to production, or enable spending until the pull request is reviewed, CI passes, and the complete spend authorisation flow is implemented and approved.
