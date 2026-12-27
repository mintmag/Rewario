# Rewario external integration configuration register

## Integration principle

Rewario's customer journeys and internal transaction contracts are designed to operate before any external provider account is approved. Each integration has a provider adapter boundary, server-side configuration requirements, explicit activation control and a safe unavailable state.

The repository must never contain live provider credentials. Do not put secrets in browser JavaScript, HTML, committed environment files, screenshots or customer-visible configuration.

## Provider configuration placeholders

The following names are configuration keys only. They are not real credentials or active endpoints.

| Capability | Primary configuration placeholders | Readiness |
| --- | --- | --- |
| Payment collection | `PAYMENT_PROVIDER`, `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET` | Awaiting provider approval |
| Airtime and data | `VTPASS_ENVIRONMENT`, `VTPASS_BASE_URL`, `VTPASS_API_KEY`, `VTPASS_PUBLIC_KEY`, `VTPASS_SECRET_KEY`, plus backup-provider placeholders | VTpass sandbox/live adapter and customer purchase/re-query flow implemented; provider credentials and live API provisioning pending |
| Bill payments | `BILL_PROVIDER`, `BILL_PROVIDER_API_URL`, `BILL_PROVIDER_API_KEY` | Awaiting provider approval |
| SMS | `SMS_PROVIDER`, `SMS_API_URL`, `SMS_API_KEY`, `SMS_SENDER_ID` | Awaiting provider approval |
| WhatsApp | `WHATSAPP_PROVIDER`, `WHATSAPP_API_URL`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | Awaiting provider approval |
| Email | `EMAIL_PROVIDER`, `EMAIL_API_URL`, `EMAIL_API_KEY`, `EMAIL_FROM_ADDRESS` | Awaiting provider approval |
| AI Message Studio | `AI_PROVIDER`, `AI_API_URL`, `AI_API_KEY`, `AI_MODEL` | Awaiting provider approval |
| Logistics | `LOGISTICS_PROVIDER`, `LOGISTICS_API_URL`, `LOGISTICS_API_KEY`, `LOGISTICS_WEBHOOK_SECRET` | Awaiting provider approval |
| Travel | `TRAVEL_PROVIDER`, `TRAVEL_API_URL`, `TRAVEL_API_KEY`, `TRAVEL_WEBHOOK_SECRET` | Awaiting provider approval |
| Mobility | `MOBILITY_PROVIDER`, `MOBILITY_API_URL`, `MOBILITY_API_KEY`, `MOBILITY_WEBHOOK_SECRET` | Awaiting provider approval |
| Voice calls | `VOICE_PROVIDER`, `VOICE_API_URL`, `VOICE_API_KEY` | Awaiting provider approval |

## Paystack integration placeholders

Paystack is the intended primary payment collection provider. Its server-side adapter, checkout orchestration, verification and webhook handling are implemented in the repository, but **no Paystack environment is configured or activated**.

| Configuration name | Purpose | Current value |
| --- | --- | --- |
| `PAYMENT_ENVIRONMENT` | Explicit environment selector (`test` or `live`) | Placeholder; unset |
| `PAYSTACK_SECRET_KEY` | Server-side transaction initialization and verification key | Placeholder; unset |
| `PAYSTACK_WEBHOOK_SIGNING_SECRET` | Verifies the timestamped `Paystack-Signature` webhook header | Placeholder; unset |
| `PAYSTACK_PUBLIC_KEY` | Only needed if a future Inline checkout is introduced | Not required for hosted checkout |

Test and live credentials must remain outside the repository and browser code. Do not configure the credentials shared in chat. They are not stored in GitHub or Supabase. When the owner explicitly approves test configuration, rotate any credentials that have been exposed and add replacement values directly through the hosting platform's secret manager. Keep test and live environments isolated. No payment request or charge has been initiated by this placeholder-only setup.

## VTpass airtime and data integration

VTpass is the intended primary VTU provider. A server-only adapter is available at `supabase/functions/_shared/vtu-providers/vtpass.ts`. It supports both official VTpass environments and accepts only the exact sandbox (`https://sandbox.vtpass.com/api`) or live (`https://vtpass.com/api`) base URL matching `VTPASS_ENVIRONMENT`.

| Secret/configuration | Purpose | Sandbox setting |
| --- | --- | --- |
| `VTPASS_ENVIRONMENT` | Environment selector | `sandbox` |
| `VTPASS_BASE_URL` | API base URL | `https://sandbox.vtpass.com/api` in sandbox; `https://vtpass.com/api` in live |
| `VTPASS_API_KEY` | Static API key | Owner-configured secret |
| `VTPASS_PUBLIC_KEY` | GET requests such as data catalogue | Owner-configured secret |
| `VTPASS_SECRET_KEY` | POST requests such as purchase and re-query | Owner-configured secret |

VTpass documents the static API key plus public key for GET requests, and static API key plus secret key for POST requests. Credentials must be generated separately in the sandbox profile and stored only in Supabase Edge Function Secrets. Do not commit them or paste them into chat. For production, obtain a separately provisioned live VTpass account and generate its own live API key, public key and secret key. Set `VTPASS_ENVIRONMENT=live`; the adapter then accepts only `https://vtpass.com/api`. Keep sandbox and live credentials separate, and never copy sandbox keys into the live environment.

Supported adapter operations:
- Fetch data bundle variations for MTN, Airtel, Glo and 9mobile.
- Submit airtime and data purchases with a unique VTpass request ID.
- Re-query the original request ID after pending or uncertain outcomes.
- Normalize provider results into success, pending, failed or unknown. A response is never treated as successful unless VTpass reports a delivered/successful transaction with success code.
- Preserve the request ID on timeout or unreadable responses. Never automatically repeat a purchase after an ambiguous result.

VTpass request IDs use the Africa/Lagos date and time prefix `YYYYMMDDHHmm`, followed by a unique suffix. Sandbox test scenarios and exact payloads are documented by VTpass; no real airtime is delivered from sandbox.

The adapter is connected to the authenticated purchase, data catalogue and re-query flows. Set `VTPASS_ENVIRONMENT=sandbox` for sandbox credentials or `VTPASS_ENVIRONMENT=live` with separately provisioned live credentials for production. ### Rewario purchase and balance protection\n\n- `supabase/functions/vtu-purchase/index.ts` authenticates the customer, rate-limits requests, validates the selected bundle against the live sandbox catalogue, reserves Rewario Credit and then submits the provider request.\n- `supabase/functions/vtu-requery/index.ts` lets an authenticated customer reconcile only their own purchase using the original VTpass request ID.\n- Migration `078_vtu_credit_reservation_and_ledger.sql` creates the VTU transaction record and server-only RPCs. Reservation debits the existing general Rewario Credit account through the append-only credit ledger in the same database transaction.\n- A definitive provider failure returns the reserved value through a distinct immutable refund ledger entry. Pending and ambiguous outcomes retain the reservation until re-query resolves them.\n- Repeated purchase requests with the same customer idempotency key return the original VTpass request ID. The system re-queries that reference rather than blindly submitting a second purchase.\n- The customer purchase flow supports sandbox and live environments. Live transactions require VTpass to provision the live API account, the matching live credentials in Supabase Edge Function Secrets, the live base URL, successful sandbox tests, and an approved controlled production launch.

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


## Future payment gateway onboarding

Rewario's payment provider registry supports multiple gateway records and route configurations. The Admin → Payment gateways workspace (/admin/payments/) can register a new provider route for a country, currency and payment method. New routes are always disabled and non-primary.

A gateway must not be enabled or made primary merely because its provider record exists. Before activation, an engineer must:
1. Implement a server-only adapter that validates checkout URLs, amount units, currency, merchant references, customer identity and provider verification responses.
2. Register the adapter in supabase/functions/_shared/payment-adapter-registry.ts.
3. Integrate checkout initialisation and server-side verification in the payment orchestration.
4. Implement the provider's signed webhook receiver and atomic settlement path, or document why verified polling is the settlement source.
5. Add provider-specific unit, integration, duplicate-webhook, timeout and uncertain-initialisation tests.
6. Add the secret value only to Supabase project secrets; store only its environment-variable name in payment_provider_configs.credential_secret_name.
7. Verify the provider against the supported country/currency/payment-method route before enabling it.

After the adapter is deployed and its secret exists, an authorised administrator can enable the route and make it primary. Primary selection is scoped by country, currency and payment method. Existing payment reservations retain their original gateway and are never silently migrated or automatically charged again through a different provider.
