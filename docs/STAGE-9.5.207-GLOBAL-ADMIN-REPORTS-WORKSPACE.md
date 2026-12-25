# Stage 9.5.207 — Global Super Admin reports workspace

## Reports interface

- Added a dedicated `/admin/reports/` workspace linked from the administration navigation.
- The first report is support SLA performance, using the existing aggregate reporting endpoint.
- Date filters use Africa/Lagos (WAT), default to the most recent 30 days and enforce a maximum 90-day reporting period.
- The dashboard displays ticket volume, SLA coverage, first-response and resolution breaches, average response/resolution time, current open/paused counts and staff-only warning totals.
- Daily ticket/breach trends are displayed in a responsive table.
- Super Admins can export the daily aggregate trend to CSV.

## Access and privacy

- The reporting page is private and excluded from search indexing.
- The report API independently verifies the signed-in user's global `super_admin` role and global wildcard scope. The browser does not grant access based on hidden UI controls.
- Requests use `no-store` and the report endpoint returns aggregate data only. No customer names, contact details, ticket messages or message bodies are exported.
- Users without the global Super Admin role receive a server-side 403 response.

## Verification

- Added regression coverage for private-page metadata, navigation, global role/scope enforcement, date bounds, no-store requests, aggregate-only data and CSV export.
- Shared CI runs the new admin reports regression test.
- No migration or hosted database change was added.
