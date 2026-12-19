# Stage 9.5.102 — Provider Checkout Initialization Ambiguity

## Status

Engineering finding and implementation contract. This document does not claim that checkout recovery has been implemented.

## Scope

This stage addresses one remaining payment-initiation failure window:

1. Rewario reserves one immutable payment row and provider reference.
2. Rewario sends the provider's hosted-checkout initialization request.
3. The provider may accept the request and create a checkout session.
4. Rewario may lose the response, time out, crash, or fail to persist the returned checkout URL.
5. A client retry currently reaches the initialization call again because no valid checkout URL was persisted.

The payment row and reference remain stable, which prevents Rewario from silently creating a second payment row. It does not guarantee that the customer can recover the original hosted-checkout URL.

## Provider contract evidence

- Paystack documents the transaction reference as unique. Its transaction error documentation identifies a duplicate transaction reference as a reference already used on the integration. The transaction initialization API returns the authorization URL only in the initialization response.
- Flutterwave Standard documents `tx_ref` as a unique reference for every transaction. Its verify-by-reference API can locate a transaction, but the verification response is not a documented mechanism for retrieving the original hosted-checkout URL.

Consequently, the application must not assume either provider offers an idempotent checkout-creation retry or a way to reconstruct the lost hosted-checkout URL from a reference.

## Required invariant

**An uncertain provider initialization must never trigger an automatic second initialization request.**

The same Rewario payment row and provider reference must remain the canonical payment identity. No alternate provider, new reference, or second checkout may be silently created to work around an ambiguous outcome.

## Required state model

Implement a durable checkout-initialization state machine, separate from payment settlement status:

- `not_started`: no initialization request has been authorised.
- `initializing`: one worker owns a short, fenced initialization lease.
- `ready`: the provider returned a valid hosted-checkout URL and Rewario durably stored it.
- `unknown`: the request may have reached the provider, but Rewario cannot prove whether a checkout was created or recover the URL.
- `rejected`: provider definitively rejected the initialization request before creating a checkout; this must be based on a classified provider response, not a generic timeout or network error.

Do not treat a lease expiry as proof that the provider did not receive the request. Lease expiry transitions to `unknown`, not back to `not_started`.

## Required concurrency and persistence behavior

1. Claim initialization atomically in Postgres before making the provider network call.
2. Use a random claim token and a database-clock lease. Only the current token may persist a checkout URL or definitive result.
3. Do not allow a second concurrent request with a different HTTP idempotency key to start another provider initialization for the same payment.
4. Persist the validated provider checkout URL and the `ready` state atomically under the current claim token.
5. If the provider accepted the request but the response or database write is lost, mark the outcome `unknown` when possible. If the worker crashes, the next observer must convert an expired `initializing` lease to `unknown`.
6. A repeated client request may return the stored URL only in `ready`. For `initializing` or `unknown`, return a clear pending/reconciliation response and do not call the provider's initialize endpoint again.
7. Never put access codes, provider secrets, card data, CVV/CVC, ATM PINs, or raw provider payloads into logs or audit metadata.

## Recovery policy

- A background reconciliation worker may query the original provider using the original reference to determine whether a payment has already been created or settled. It must not issue a new initialization request.
- Verification success must follow the existing exact-match rules before any value is issued.
- If a checkout exists but its hosted URL cannot be recovered, assign the payment to an operational exception. Do not create a replacement checkout automatically.
- A new checkout attempt may be considered only through a separately audited administrative recovery workflow after the original provider-side attempt has been conclusively shown to be unusable or cancelled. It must use a new, separately recorded provider-attempt identity and preserve the original attempt history.
- Do not mark a payment failed solely because the initialization HTTP request timed out.

## Required regression tests

- Provider accepts initialization but the HTTP response is lost: no second initialize request is sent on retry.
- Provider returns a valid URL but the database persistence response is lost: reconciliation does not create a second provider session.
- Two concurrent requests with different idempotency keys: only one initialization claim succeeds.
- Worker crashes after claim and before provider call: lease expiry becomes `unknown`; no automatic reinitialization occurs.
- Worker crashes after provider acceptance: lease expiry becomes `unknown`; no automatic reinitialization occurs.
- Stale initialization claim token cannot persist a URL or overwrite a newer state.
- A ready checkout returns the same stored URL on repeated requests.
- A definitive provider rejection is classified separately from timeout, connection reset, malformed response, and database write ambiguity.
- No test issues gift value from a checkout URL or browser redirect.

## Release boundary

Do not apply any new migration to the live Supabase project or activate live provider credentials as part of this stage. Validate the schema, concurrency behavior, and fault-injection tests against the isolated local Supabase stack first.
