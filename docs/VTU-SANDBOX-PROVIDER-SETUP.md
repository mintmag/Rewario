# Rewario VTU sandbox provider evaluation and setup

## Current decision

VTU.ng is the first documented sandbox candidate for Rewario's airtime and data integration. Paybeta is recorded as a possible secondary candidate. Neither provider has been contracted, configured, connected or activated. The provider registry keeps the VTU capability disabled.

This is an integration evaluation, not a claim that Rewario has a provider account or access to its API credentials.

## VTU.ng sandbox

Official developer documentation: https://developer.vtu.ng/docs

- Sandbox base URL: `https://sandbox.vtu.ng/v1`
- Live base URL: `https://api.vtu.ng/v1` — deliberately not configured in Rewario.
- Sandbox secret key prefix: `vtu_sk_test_`
- Sandbox public key prefix: `vtu_pk_test_`
- Authentication: server-side Bearer token (or the documented `X-API-Key` header).
- Financial write requests require an `Idempotency-Key`.
- Sandbox transactions simulate outcomes and do not contact real telecom or utility providers.
- Sandbox rate limit documented as 10 requests per minute per key.
- Sandbox transaction records are stateless; use the purchase response and sandbox webhook events rather than relying on live transaction-history lookup behaviour.

### Published airtime/data test cases

| Test phone number | Expected sandbox outcome |
| --- | --- |
| `09012341234` | Completed |
| `09012340000` | Refunded |
| `09012349999` | Remains processing |

The provider documents that Tier 2 identity verification (BVN/NIN) must be approved before sandbox keys can be generated. Tier 2 is therefore an onboarding requirement for obtaining an actual test key; Rewario cannot generate one without the account holder completing the provider's verification.

### Credential placeholders

The following are names only. No values have been supplied or stored.

| Configuration name | Purpose |
| --- | --- |
| `VTU_ENVIRONMENT` | Must be explicitly set to `sandbox` for this first integration |
| `VTU_NG_SANDBOX_BASE_URL` | Sandbox API origin only |
| `VTU_NG_SANDBOX_SECRET_KEY` | Secret test key, server-side only |
| `VTU_NG_WEBHOOK_SECRET` | HMAC webhook verification secret |
| `VTU_NG_SANDBOX_WEBHOOK_URL` | Rewario sandbox callback URL, after deployment |

The adapter must reject live-key prefixes, live hostnames, a non-sandbox environment, missing credentials and unverified webhook signatures. There must be no browser-side API calls and no fallback from sandbox to live.

### Webhook and transaction safety

VTU.ng documents HMAC-SHA256 verification over the exact raw request body using `X-VTU-Signature-256`, with constant-time comparison. It documents the transaction lifecycle as `processing`, `completed`, `failed`, `refunded` and `cancelled`.

Rewario must:
- persist its own immutable purchase reference and idempotency key before sending a provider request;
- never retry a transaction while it is processing or while the result is uncertain;
- reconcile uncertain requests using the original idempotency key;
- accept a completion event only after signature verification, event deduplication and matching the stored Rewario purchase;
- keep provider status separate from Rewario's customer-facing order status;
- credit/reverse Rewario value only through a separately reviewed atomic ledger workflow;
- keep all sandbox test outcomes isolated from production gift value, customer balances and rewards.

## Secondary candidate: Paybeta

Official docs: https://docs.paybeta.ng/overview

Paybeta advertises a separate sandbox base URL (`https://api.sandbox.paybeta.ng`), server-side API-key authentication, airtime/data endpoints, transaction webhooks and broader bill services. Its documentation says a sandbox account must be created and API access requested; production requires a separate approval. It remains an evaluation candidate only and is not selected as a live backup.

## Obtaining a VTU.ng test key

1. Open https://app.vtu.ng/ and create an account.
2. Complete the provider's Tier 2 identity verification in the account profile.
3. Open the Developer section and create a sandbox key pair.
4. Configure the sandbox webhook endpoint only after Rewario's sandbox callback is deployed.
5. Keep the secret key and webhook secret out of GitHub, browser code, screenshots and public pages.

Do not send the key in chat. When ready, enter it directly into the Supabase Edge Function secret manager under the names above. Rewario's source repository should continue to contain placeholders only.

## Current implementation boundary

This repository change records the provider selection candidates and configuration contract. It does not create a VTU.ng account, generate a test key, submit purchases, change Rewario's production routing, apply database migrations or deploy an Edge Function. All VTU requests remain disabled until the server-side adapter, webhook handler, transaction persistence and reconciliation workflow have been tested and reviewed.

## References

- VTU.ng developer documentation: https://developer.vtu.ng/docs
- Paybeta developer documentation: https://docs.paybeta.ng/overview
