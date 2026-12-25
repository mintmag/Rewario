# Stage 9.5.138 — Code-first delivery reset and customer VTU surface

## Delivery-order decision
Development now prioritises completion of all agreed application folders and files before new database migrations. Existing migrations remain in place as the current backend foundation; no new migration is introduced by this stage. Later data/API reconciliation will compare the completed application contracts with the existing schema and produce only the necessary consolidated migrations.

The implementation sequence in `docs/IMPLEMENTATION-SEQUENCE-CODE-FIRST-PARTNER-READY.md` is the governing plan. The goal is a complete, honest partner-demonstration platform with external integrations clearly marked as awaiting approval.

## Provider boundary
- Added a provider registry for payments, VTU, bills, SMS, WhatsApp, email, AI and logistics.
- All providers are disabled by default and require later server-side configuration.
- Added a VTU request contract with Nigerian mobile number validation and bounded airtime/data request validation.
- The browser never calls a VTU provider directly.
- The adapter fails closed while the provider is unconfigured. It cannot report a successful top-up or data delivery.
- No credentials or secrets are stored in source code.

## Customer interface
- Added `/customer/value-services/` for standalone airtime and data journeys.
- Added network and recipient-number selection, airtime amount and future bundle selection, responsive styling, accessible status messaging and clear provider-pending disclosure.
- Payment, live bundle catalogue, final pricing, fulfilment, receipts and transaction history remain integration-pending; the page does not collect payment or simulate a completed top-up.

## Verification and release boundary
- This is an application-code stage; it adds no SQL migration.
- No live Supabase migration, Edge Function deployment, provider activation, PR merge or production deployment is performed.
- Run browser JavaScript syntax checks and existing shared tests. The clean local migration bootstrap is currently blocked only by the production smoke check's expected migration-count assertion; the supplier invitation SQL smoke itself passed. Resolve that baseline assertion during the later migration reconciliation phase unless it blocks code-only CI.
