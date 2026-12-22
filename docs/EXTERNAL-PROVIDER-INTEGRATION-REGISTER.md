# Rewario external integration configuration register

## Integration principle

Rewario's customer journeys and internal transaction contracts are designed to operate before any external provider account is approved. Each integration has a provider adapter boundary, server-side configuration requirements, explicit activation control and a safe unavailable state.

The repository must never contain live provider credentials. Do not put secrets in browser JavaScript, HTML, committed environment files, screenshots or customer-visible configuration.

## Provider configuration placeholders

The following names are configuration keys only. They are not real credentials or active endpoints.

| Capability | Primary configuration placeholders | Readiness |
| --- | --- | --- |
| Payment collection | `PAYMENT_PROVIDER`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | Awaiting provider approval |
| Airtime and data | `VTU_PRIMARY_PROVIDER`, `VTU_PRIMARY_API_URL`, `VTU_PRIMARY_API_KEY`, `VTU_BACKUP_PROVIDER`, `VTU_BACKUP_API_URL`, `VTU_BACKUP_API_KEY` | Awaiting provider approval |
| Bill payments | `BILL_PROVIDER`, `BILL_PROVIDER_API_URL`, `BILL_PROVIDER_API_KEY` | Awaiting provider approval |
| SMS | `SMS_PROVIDER`, `SMS_API_URL`, `SMS_API_KEY`, `SMS_SENDER_ID` | Awaiting provider approval |
| WhatsApp | `WHATSAPP_PROVIDER`, `WHATSAPP_API_URL`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Awaiting provider approval |
| Email | `EMAIL_PROVIDER`, `EMAIL_API_URL`, `EMAIL_API_KEY`, `EMAIL_FROM_ADDRESS` | Awaiting provider approval |
| AI Message Studio | `AI_PROVIDER`, `AI_API_URL`, `AI_API_KEY`, `AI_MODEL` | Awaiting provider approval |
| Logistics | `LOGISTICS_PROVIDER`, `LOGISTICS_API_URL`, `LOGISTICS_API_KEY`, `LOGISTICS_WEBHOOK_SECRET` | Awaiting provider approval |
| Travel | `TRAVEL_PROVIDER`, `TRAVEL_API_URL`, `TRAVEL_API_KEY`, `TRAVEL_WEBHOOK_SECRET` | Awaiting provider approval |
| Mobility | `MOBILITY_PROVIDER`, `MOBILITY_API_URL`, `MOBILITY_API_KEY`, `MOBILITY_WEBHOOK_SECRET` | Awaiting provider approval |
| Voice calls | `VOICE_PROVIDER`, `VOICE_API_URL`, `VOICE_API_KEY` | Awaiting provider approval |

## Paystack test-mode configuration

Paystack is Rewario's primary payment collection provider. The current Rewario checkout uses Paystack-hosted checkout, so the server-side adapter needs the test secret key and the separate test webhook signing secret.

| Supplied credential type | Server configuration name | Use |
| --- | --- | --- |
| Paystack test secret key (`sk_test_…`) | `PAYSTACK_SECRET_KEY` | Server-side transaction initialization and verification |
| Paystack test webhook signing secret (`whsec_…`) | `PAYSTACK_WEBHOOK_SIGNING_SECRET` | Verifies the timestamped `Paystack-Signature` webhook header |
| Paystack test public key (`pk_test_…`) | `PAYSTACK_PUBLIC_KEY` | Not required for the current hosted-checkout flow; reserve for a future Inline checkout |
| Paystack restricted test key (`rk_test_…`) | Not configured | Not used by the current full transaction flow; do not substitute it for the secret key |

Add the two required values only in the Supabase Edge Function secret manager for the Rewario project. Do not put any credential value in this repository, a migration, a browser bundle, a GitHub issue, or a customer-facing page. Keep test credentials separate from any future live credentials. The adapter rejects restricted keys where a full Paystack secret key is required.

The keys supplied during this conversation are not stored in GitHub and have not been installed in Supabase. Because secret values were shared in a chat, rotate the test secret and webhook signing secret in Paystack before relying on them, then configure the replacement values in Supabase. No test charge has been initiated by this documentation change.

## Payment collection

The existing server-side Paystack adapter is the intended primary collection integration. Flutterwave is a separately selected backup route. A provider's response or browser redirect is not proof of payment: the server must verify the transaction directly, compare amount/currency/reference/customer details, process a verified webhook and use the existing atomic payment funding path. Do not automatically fail over an ambiguous payment to another provider.

## Airtime, data and bill fulfilment

The browser validates and presents customer input only. Provider credentials and fulfilment requests belong in authenticated server-side functions. Before activation, implement provider-specific product catalogues, quote expiry, idempotent purchase creation, signed callbacks, status polling/reconciliation, reversal/refund handling and ledger posting. A timeout after a provider request is an unknown outcome, not permission to submit a duplicate purchase.

Primary and backup VTU providers must use the same canonical Rewario transaction contract. Failover is allowed only when the primary outcome is known not to have been accepted; otherwise reconcile by provider reference before retrying.

## Notifications and media

SMS, WhatsApp and email adapters must share delivery intents, template/version tracking, consent rules, idempotency, provider message IDs and delivery-state callbacks. Voice calls require a separate consent and retry policy. Media upload must use private object storage and short-lived access, not database blobs.

## Safe demonstration mode

Demonstration data must be visibly identified as sample data and must never create a paid transaction, issue gift value, claim an external delivery, or mark a real customer order as fulfilled. Demo mode must be impossible to enable in production. Live activation requires provider approval, server-side secrets, webhook verification, operational runbooks and successful end-to-end tests.

## Activation checklist

1. Obtain written provider approval and production account details.
2. Add credentials to the hosting platform's server-side secret manager.
3. Configure exact provider URLs and callback allow-lists from the provider's official documentation.
4. Verify webhook signatures and replay protection.
5. Test successful, rejected, pending, duplicate, timeout and reversal cases in provider sandbox.
6. Confirm reconciliation, settlement and ledger handling.
7. Enable the route through an audited server-side configuration change.
8. Run a controlled low-value production smoke transaction before public launch.

No live credentials, endpoints or provider activation are included in this configuration register.
