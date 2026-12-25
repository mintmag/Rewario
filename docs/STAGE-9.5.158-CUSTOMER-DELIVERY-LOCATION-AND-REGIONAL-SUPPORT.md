# Stage 9.5.158 — Customer delivery and regional support foundations

## Delivery tracking service
- Customer delivery history reads only the signed-in sender's own physical Surprise orders.
- The service reads customer-visible fulfilment, parcel and tracking-event fields through the authenticated Supabase client and existing row-level security policies.
- Internal procurement notes, recipient contact snapshots, delivery-agent private details and proof-of-delivery evidence are not selected.
- Carrier tracking links are returned only when they are valid HTTPS URLs.
- External carrier integrations remain disabled until an approved provider is connected.

## Location service
- Added read-only access to active countries, states and cities.
- The service uses the existing public read policies in migration 004 and never writes or invents location records.
- Nigerian state list is sourced from the database; city coverage can be populated progressively.

## Regional support lookup
- Public GET endpoint returns only contacts explicitly marked public and active.
- Contacts are returned only when their country/state/city scope has an active regional support setting.
- Uses the shared persistent rate-limit store and bounded database reads.
- No internal support team, assignment, staffing or private contact records are exposed.

## Corporate workspace
- Added authenticated, read-only account/brand/campaign workspace queries.
- Access is scoped to the signed-in account owner or an active corporate member.
- Campaign creation and bulk sending remain disabled pending the audited campaign write endpoint, approval workflow and budget/ledger controls.

## Release
- No production migration, provider activation, or deployment was performed.
