# Stage 9.5.209 — Partner services governance directory

## Administration view

- Added a dedicated `/admin/partner-services/` workspace and administration navigation link.
- The directory summarises registered travel, mobility and value-service providers, provider verification status, integrations, health checks, agreements, service offers and regional availability.
- Integration summaries show environment, authentication method, supported operations, health status and whether credentials are configured.
- Offer summaries show fulfilment/booking requirements and availability without exposing commercial or customer records.

## Access and secret protection

- The `admin-partner-services-directory` Edge Function independently verifies the global Super Admin role and wildcard scope.
- Secret names are converted to boolean configured/not-configured indicators. Secret values, secret names, API keys, webhook secrets, provider contacts, internal notes, agreement documents and commission terms are not returned.
- The endpoint is rate-limited and returns no-store responses.
- This view is read-only. Provider activation, secret configuration and live-service launch remain separate audited operations.

## Verification

- Shared CI type-checks the endpoint and runs regression tests for global role scope, secret redaction and private-page access.
- No database migration or provider activation was performed.
