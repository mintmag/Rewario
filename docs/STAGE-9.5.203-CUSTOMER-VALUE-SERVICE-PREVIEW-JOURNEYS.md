# Stage 9.5.203 — Customer airtime, data and bill request previews

## Customer experience

- The Airtime & Data page now supports an interactive, validated airtime request preview: network, Nigerian mobile number and NGN amount.
- The data tab is navigable but remains unavailable until an approved provider catalogue is connected. No bundle names, prices or validity periods are fabricated.
- The Bill Payments page now allows customers to prepare a preview for electricity, television or internet service, including the relevant account-reference label and requested amount.
- Previews are rendered with text-only DOM updates and responsive styles.

## Safety boundary

- These are request previews, not transactions.
- No provider is contacted, no customer account is validated, no payment is initiated and no airtime/data/bill value is delivered.
- Provider catalogues, service fees, final totals, checkout, receipts and transaction creation remain disabled until partner approvals, sandbox tests and the complete reconciliation/refund path are ready.
- Gift redemption remains separate from standalone airtime/data purchases.

## Verification

- Extended customer regression tests for private-page/PWA posture, interactive preview flows and explicit no-provider/no-payment disclosures.
- Browser JavaScript syntax and shared Deno regression tests run in CI.
- No migration, provider credential, production payment route or external transaction was added.
