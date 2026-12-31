# Stage 9.5.206 — Permission-scoped corporate operations workspace

## Server-side workspace read

- Added an authenticated `corporate-workspace` Edge Function. The browser no longer attempts direct reads from corporate tables that intentionally have no authenticated SELECT grants.
- Every request validates the signed-in user and active account membership; the account owner is recognised separately.
- The endpoint uses service-role reads only after explicit membership validation and returns a bounded, no-store workspace projection.
- Private brand logo bucket/path values are removed from the response. The endpoint returns only short-lived signed logo URLs.

## Operational summaries

The workspace returns and displays:
- Campaign drafts, briefs and aggregated recipient progress by status.
- Campaign budgets and amount totals only to owner, business administrator and finance manager roles.
- Approval stage/status only to owner, business administrator and approver roles.
- Recipient-list names and counts, never recipient personal rows.
- Gift-batch progress and status; amount totals are hidden from non-finance roles.
- Recipient import status and validation counts without filenames, storage paths or error payloads.
- Department names, active member counts by role, authorised billing profiles and a sanitised recent activity timeline.

## Privacy and transaction boundary

- No recipient names, emails, phone numbers, WhatsApp numbers, imported source files, storage paths, approval comments or raw event metadata are returned.
- Financial and approval projections are permission-scoped on the server, not merely hidden by the browser.
- The workspace is read-only. It does not create budgets, approve campaigns, import recipients, reserve funds, initiate payments or send gifts.

## Verification

- Shared CI type-checks the new endpoint.
- Business-portal regression tests cover active membership, finance/approval role scopes, signed logos and recipient privacy.
- No migration was added; the existing corporate schema and RLS boundaries are reused.
