# Stage 9.5.102 — Provider Checkout Initialization Ambiguity

## Status

Implemented in repository code and isolated CI tests; live Supabase migration, provider activation and deployment remain intentionally out of scope.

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


## Implemented repository changes

- Added migration `051_durable_payment_checkout_initialization.sql` with a private, RLS-enabled state table and service-role-only RPCs to claim, complete, and mark an initialization as unknown.
- The claim is serialized against the canonical payment row and uses a database-clock 90-second lease plus a random claim token.
- The only automatic transition from an expired `initializing` state is to `unknown`. Neither a different HTTP idempotency key nor a later retry can claim it again.
- A ready checkout URL is stored in the initialization table in the same database update that changes the state to `ready`. The URL is checked against the provider-specific hosted-checkout hostname.
- Completion now locks and rechecks the payment row; it refuses to publish a checkout URL if settlement or cancellation has already made the payment terminal. It also verifies the immutable original provider reference, including legacy references that differ from Rewario's merchant reference.
- Migration backfill adopts only legacy URLs that match the exact Paystack or Flutterwave hosted-checkout host/path pattern. Other legacy provider metadata is not trusted.
- `create-payment` now claims initialization before making a provider call. It returns the same durable URL only for `ready`; concurrent, expired or ambiguous attempts return a pending reconciliation response and do not initialize again.
- Provider errors are conservatively classified as ambiguous. The existing adapters do not expose a complete provider-specific definitive-rejection taxonomy, so this implementation deliberately does not set `rejected` automatically.
- Added `tests/sql/payment_checkout_initialization_fencing.sh` to exercise claim exclusivity, lease-expiry-to-unknown, stale-token rejection, no reinitialization of unknown attempts, and replay of an already committed URL.
- The full Supabase bootstrap workflow now applies migration 051, asserts the new RPC security boundary, and runs the checkout-initialization regression.

## Important remaining limitation

This stage prevents a second automatic checkout initialization; it does **not** yet provide a complete reconciliation operator or a guaranteed way to recover a provider-created URL that was lost before persistence. An `unknown` payment must be investigated against the original provider and, if the hosted URL cannot be recovered, assigned for support/admin resolution. A separate audited recovery flow and provider-specific definitive-rejection classifiers remain follow-on work.

No live Supabase migration was applied, no provider credentials were activated, no customer payment was made, and no Edge Function was deployed.
