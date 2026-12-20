# Stage 9.5.116 — Atomic customer support intake API

## Existing foundation

The repository already has the Stage 9.8.18 support schema: regional operating settings and contacts, support teams and members, support tickets, assignment history, customer/staff messages, ticket events, escalation rules and escalation history. The existing support tables have RLS enabled, customer read policies and no direct customer write privileges. The support agent role already has `view_support_tickets` and `manage_support_tickets`.

This stage reuses that schema rather than creating a duplicate ticketing database.

## Delivered in this stage

- Added `059_atomic_customer_support_intake.sql`, extending the allowed ticket categories for airtime/data, bill payments and corporate gifting.
- Added a service-role-only database function that creates the ticket, initial customer message and creation event in one transaction.
- Added authenticated `support-tickets` Edge Function for customer case creation and paginated case history.
- The verified JWT supplies the customer ID; request-body user IDs are rejected as unsupported.
- Case history explicitly filters to the authenticated owner and excludes internal notes. Pagination fetches one extra row to determine whether another page exists.
- Added persistent per-user/IP rate limiting, strict field allow-lists, bounded input and basic secret-submission blocking. Transaction linking is deliberately not exposed yet: a safe owner-verified lookup for every transaction family must be implemented before accepting customer-supplied record IDs.
- Added the browser support service wrapper and JWT-only GET request.
- Configured JWT verification and added the function/migration to shared CI path and typecheck declarations.

## Security boundaries

- No card number, CVV, password, OTP, gift reveal PIN or redemption secret should be submitted in a support message.
- The service-role key remains server-only.
- The atomic RPC is executable only by `service_role`; anon and authenticated cannot invoke it directly.
- Customer ticket listing is always filtered by the verified user ID.
- Internal notes are never selected into customer responses.

## Not yet delivered

This is the first backend slice, not a complete support system. Customer replies, staff case workspace, assignment/status/escalation actions, SLA worker, secure attachments, help-centre CMS, regional contact-management API, transaction-owner lookup and live WhatsApp/email/telephone integrations remain subsequent stages.

## Verification boundary

The migration and Edge Function are committed to the feature branch only. No production Supabase database, live support channel, provider credential or deployment was changed. CI and database smoke tests must pass before merge or release.
