# Stage 9.5.39 — Customer Notification Inbox API

## Delivered

- Adds the authenticated `notification-inbox` Edge Function.
- GET returns a bounded page of the caller's own inbox rows, ordered newest first, with archived and unread filters.
- POST supports mark-read, mark-unread, archive, unarchive and mark-all-read.
- Uses the caller's JWT-scoped Supabase client for every query and mutation. It never uses the service-role client.
- Row ownership remains enforced by the existing notification inbox RLS policies. Migration 043 limits customer updates to read/archive columns.
- Request contracts reject unknown fields, invalid UUIDs, unsupported actions, invalid pagination, oversized bodies and non-JSON mutation requests.
- Response fields deliberately exclude user IDs, job IDs, provider data and any notification delivery secrets.

## API

- `GET /functions/v1/notification-inbox?limit=20&offset=0`
- Optional filters: `include_archived=true`, `unread_only=true`.
- `POST /functions/v1/notification-inbox` with one of:
  - `{"action":"mark_read","notification_id":"<uuid>"}`
  - `{"action":"mark_unread","notification_id":"<uuid>"}`
  - `{"action":"archive","notification_id":"<uuid>"}`
  - `{"action":"unarchive","notification_id":"<uuid>"}`
  - `{"action":"mark_all_read"}`

Page size is 1–50; offset is capped at 10,000. All responses are non-cacheable. Authentication is required for both methods.

## Security and boundaries

- The endpoint trusts only the verified Supabase bearer identity and does not accept a user ID.
- RLS isolates rows by authenticated user.
- The authenticated client is used so column grants and RLS both apply.
- No notification content, ownership, action URL or related-entity reference can be changed.
- No push notification, external provider, scheduled job, or production deployment is activated by this stage.

## Verification

The shared Deno workflow type-checks the endpoint and runs pure contract tests. PostgreSQL migration 043 and inbox write-boundary tests remain covered by the recipient notification delivery workflow.
