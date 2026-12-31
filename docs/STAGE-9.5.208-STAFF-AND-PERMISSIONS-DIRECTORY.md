# Stage 9.5.208 — Global Super Admin staff and permissions directory

## Staff governance view

- Added a dedicated `/admin/staff/` workspace and administration navigation link.
- Displays the system role catalogue, role descriptions, mapped permission keys, and role assignment counts by global/country/state/city scope.
- Highlights the number of global Super Admin assignments and regional assignment coverage.
- The view is intentionally read-only. It does not create users, invite staff, assign roles or alter permissions.

## Access and privacy

- The `admin-staff-directory` Edge Function independently verifies the signed-in user's `super_admin` role with global scope and wildcard scope ID.
- Only the global Super Admin receives the role/permission catalogue and aggregated assignment data.
- The response does not include user IDs, staff names, email addresses, phone numbers, authentication records or assignment actors.
- The endpoint is rate-limited and returns no-store responses.
- The database's unique global Super Admin index remains authoritative; the interface does not bypass or weaken it.

## Verification

- Added regression tests for private-page metadata, navigation, global Super Admin authorization, role/permission mapping and identity redaction.
- Shared CI type-checks the endpoint and runs the staff directory regression test.
- No migration was added. The existing role, permission and assignment tables are reused.
