# Rewario Financial Security and Spend Authorisation

## Status

Architecture and repository/database audit. This document does not change production balances, wallet permissions, payment providers, Supabase settings, or customer purchase availability. Implementation must be delivered in reviewed migrations and Edge Function changes, with tests, before any spending service is enabled.

## Confirmed current-state findings

- `credit_accounts` contains a general NGN Rewario Credit account and a separate `gift_only` account. Customer wallet reads currently expose only the general account.
- `credit_ledger_entries` is the append-only financial history and `post_credit_ledger_entry` is the existing ledger posting boundary.
- Rewards use separate `reward_accounts` and `reward_points_ledger` tables. Rewards points must remain distinct from Rewario Credits and must not be treated as cash or spendable credit unless an explicit future conversion rule is approved.
- The Rewario Credit customer service currently reports read-only status; top-ups are disabled.
- The customer Airtime & Data page and Bill Payments page are explicitly in preview mode and do not submit purchases.
- The `vtu-purchase` Edge Function and `reserve_vtu_purchase` database RPC already implement a server-side credit reservation and ledger debit for VTU purchases. The customer page is not enabled. The reservation RPC currently has no transaction PIN/step-up authorisation input.
- The customer `create-gift` function creates an unfunded digital gift draft. It explicitly says payment is still required. It is not itself the final spend/checkout boundary.
- Existing migrations and payment code include idempotency, atomic ledger posting, and provider reconciliation protections. These must be preserved.

## Required product behaviour

### Actions that do not require transaction authorisation

- Browse marketplace listings.
- View gift cards and product details.
- Select products or a gift-card design.
- Compose a gift, enter recipient details, and save a draft.
- Add airtime, data, or utility items to a gift before checkout.
- Deposit/top up Rewario Credits. The external payment provider/bank may apply its own authentication.

### Actions that require transaction authorisation

- Final confirmation of sending a completed digital gift.
- Final confirmation of sending a gift card with marketplace products attached.
- Final confirmation of a gift containing airtime, data, or bill/utility items.
- A standalone airtime purchase.
- A standalone data purchase.
- A standalone electricity, television, internet, or other supported bill payment.
- Any future action that debits the user's Rewario Credit balance or otherwise commits a paid customer order.

The same account-level transaction PIN should protect all these spend actions. A user may use an enrolled passkey instead, but the passkey path must perform a genuine transaction-bound WebAuthn assertion; a generic login session, fingerprint icon, or browser biometric prompt without server verification is not sufficient.

## Security architecture

### 1. Transaction PIN credential

- Separate from the account login password.
- Six-digit numeric PIN, with confirmation during initial setup.
- Store only a salted, computationally expensive password hash. Use a server-held pepper from Supabase Edge Function Secrets so a database-only disclosure does not permit offline PIN verification. Never store or log the plaintext PIN.
- Keep credential rows inaccessible to `anon` and `authenticated`; only trusted server-side functions may read or update them.
- Apply persistent failed-attempt counters, escalating temporary lockout, rate limiting, and security audit events.
- Require recent account reauthentication before first setup, change, or reset. A reset must not be possible using only an already-open browser session.
- Do not reveal whether a submitted PIN is correct in logs or analytics.
- A PIN change/reset must invalidate outstanding spend authorisations.

### 2. Transaction-bound authorisation

- A successful PIN check must create a short-lived, single-use server-side authorisation scoped to the exact action and immutable transaction details.
- The details must include the authenticated user, action type, amount in integer minor units, currency, recipient/beneficiary, selected products/services, applicable fees, and a stable transaction/idempotency reference.
- The database debit/reservation function must consume that authorisation in the same database transaction as the financial write.
- Expired, reused, mismatched, or revoked authorisations must fail closed.
- Replays of an already committed idempotent transaction may return the original outcome; they must never create a second debit or provider purchase.
- A changed amount, recipient, product, bundle, or fee requires a fresh authorisation.

### 3. Passkey authorisation

- Reuse the user's registered passkey credential only through a server-verified WebAuthn assertion.
- The WebAuthn challenge must bind to the transaction summary and expire quickly.
- Verify RP ID, allowed origin, challenge, credential ownership, signature, user-presence and user-verification flags, and replay protection on the server.
- Do not treat Supabase passkey sign-in alone as a transaction signature. Authentication proves account access; transaction authorisation must bind to the specific payment.
- If a valid transaction-bound passkey implementation is not yet available, retain the PIN as the available secure method and do not present a non-functional passkey option.

### 4. Atomic spending and insufficient balance

- Every spend endpoint must verify the authenticated owner and transaction authorisation before committing.
- Recheck the current available balance inside the same database transaction that creates the debit/reservation.
- Use the existing immutable Rewario Credit ledger and idempotency keys.
- If funds are insufficient, do not create a debit, order, gift activation, or provider purchase.
- Return a structured insufficient-balance result with the exact shortfall in NGN minor units.
- Preserve the composed gift and selected products in a recoverable draft/session. Route the customer to the Rewario Credit deposit page with the shortfall and return them to the same checkout after a provider-confirmed top-up.
- After returning from deposit, recalculate the total and balance, then request transaction authorisation again. A previous PIN/passkey confirmation must not survive a material change or be reused after the funding step.
- Never treat a browser redirect as proof of a successful deposit; use the existing provider verification and ledger funding path.

### 5. Wallet presentation

- Show Rewario Credits as a spendable NGN balance.
- Show Rewario Rewards as a separate points balance from `reward_accounts` / `reward_points_ledger`.
- Do not add reward points to Rewario Credit or use them to satisfy a credit shortfall.
- Retain the existing ledger/history boundaries and do not expose raw financial tables to the browser.

## Integration matrix

| Spend path | Current state | Required protection before activation |
|---|---|---|
| Digital gift final checkout | Draft creation exists; payment checkout is not confirmed as enabled | PIN or transaction-bound passkey, bound to complete gift/order total; atomic credit debit/payment reservation |
| Gift + marketplace items | Final checkout not confirmed as enabled | Same shared authorisation; include every item, fee and recipient |
| Gift + airtime/data/utilities | Final checkout not confirmed as enabled | Same shared authorisation; one approval for the complete checkout |
| Standalone airtime/data | Customer UI preview-only; server VTU reservation path exists | Add transaction authorisation to the database reservation boundary before enabling customer purchases |
| Standalone bills/utilities | Preview-only | Require same authorisation before any future bill reservation/debit |
| Rewario Credit deposit | Top-up disabled in customer wallet service | No Rewario transaction PIN; retain provider/bank authentication and independently verified funding |
| Marketplace browsing/selection | Available as catalogue journey | No PIN until final checkout |

## Release and test gates

Do not apply migrations to production or enable purchases until all of the following are satisfied:

1. PIN setup, verification, change, recovery and lockout tests pass.
2. No PIN, hash pepper, authorisation token, or WebAuthn private material is exposed to browser code or logs.
3. Cross-user, expired, replayed, altered-amount, altered-recipient, and concurrent authorisation tests fail safely.
4. Gift, VTU and bill spend boundaries enforce authorisation server-side; direct RPC/table access cannot bypass the check.
5. Concurrent checkout attempts cannot overspend the same credit balance.
6. Insufficient-balance checkout preserves the draft and reports the correct shortfall.
7. A confirmed top-up returns the user to the same draft, recalculates the total, and requires fresh transaction authorisation.
8. Provider timeouts, ambiguous outcomes, duplicate callbacks and retries preserve the existing payment reconciliation/idempotency guarantees.
9. Existing gift reveal, redemption, refunds, fulfilment, and recipient access are not blocked by the new spend gate.
10. Customer, merchant, supplier and admin regression suites pass.
11. A reviewed preview is verified before any production migration or release.

## Implementation sequence

1. Implement the shared transaction PIN credential lifecycle, reauthentication requirement, lockout, audit events, and secure status/setup UI.
2. Implement transaction-bound one-time authorisations and database consumption helpers.
3. Integrate the authorisation into the existing VTU reservation/debit boundary; keep the customer service in preview until provider and financial readiness are separately approved.
4. Integrate the same authorisation into final digital gift checkout and any attached marketplace/service items.
5. Integrate it into future bill/utility reservation and debit boundaries before those services are activated.
6. Add transaction-bound passkey authorisation using verified WebAuthn assertions.
7. Complete insufficient-balance funding/return-to-checkout flow without losing the draft.
8. Run security, concurrency, idempotency, financial-ledger, and end-to-end tests before release.

## Explicit non-goals

- No redesign of the gift model or marketplace.
- No PIN for browsing, product selection, gift composition, or deposits.
- No conversion of reward points into cash/credit.
- No enabling of VTU, bill payments, wallet top-ups, or payment providers as part of this architecture document.
- No production schema mutation or deployment in this stage.
