# Stage 9.5.84 — Secure read-only Admin Operations Overview

## Objective

Deliver the first useful Admin & Operations workspace module after the service-launch controls: a server-authorised, read-only overview of core operational workload.

## Delivered repository changes

- `supabase/functions/admin-overview/index.ts`: authenticated GET endpoint.
- `admin/overview.html`: responsive, noindex operations overview page.
- `admin/overview.js`: session-aware client, refresh action, safe rendering and explicit 401/403 handling.
- `admin/admin.css`: responsive metric-card styles.
- `admin/index.html`: navigation link to the new overview.
- `.github/workflows/shared-tests.yml`: endpoint type-check and path trigger.

## Security contract

- The endpoint verifies the Supabase Auth user and then checks `view_admin_dashboard` at global scope using the trusted service-role client.
- Requests are rate-limited per authenticated user and request IP.
- The response contains aggregate counts only. It does not return customer names, email addresses, phone numbers, gift references, recipient details, payment references, financial amounts, gift credentials, supplier relationships or delivery addresses.
- The browser receives no service-role key and cannot submit state changes through this endpoint.
- Responses use `Cache-Control: no-store`.
- The page is marked `noindex, nofollow, noarchive`.

## Initial metrics

- Total Digital Gift records.
- Total Rewario Surprises orders.
- Payment transactions in created, pending or processing states.
- Failed payment transactions.
- Gift redemption orders in pending or processing states.

Counts are operational indicators, not financial reporting or a substitute for provider reconciliation. They are calculated from current database records and returned with a server-generated timestamp.

## Scope and limitations

- This first overview is global-scope and intended for the initial Super Admin. Regional dashboards require a separate design that applies explicit country/state/city predicates to every metric; a regional user must not receive global counts.
- It is read-only. It does not retry payments, fulfil redemptions, edit orders, assign staff, change service launch states, contact customers or reveal personal information.
- The operational navigation entries marked Planned/Next stage are not functional modules and are labelled as such.
- The endpoint is repository code only. It has not been deployed to hosted Supabase and is not available in production until controlled deployment and super-admin bootstrap are complete.

## Acceptance checks

- Deno type-check the new endpoint.
- Run browser JavaScript syntax checks and the existing shared regression suite.
- Review mobile and desktop page layout.
- Confirm unauthorised users receive 401/403 and no aggregate data.
- Confirm the response contains only the five declared aggregate metrics and timestamp.
