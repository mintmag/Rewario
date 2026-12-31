# Stage 9.5.164 — Regional support administration workspace

- Added a private regional support administration page.
- Added a server-side read endpoint requiring the global `manage_regional_support` permission.
- The endpoint returns configured country/state/city operating regions and support contacts, with bounded queries and persistent rate limiting.
- The page shows region scope, active/paused status, service/support enablement, currency, timezone, contact count and configured support channels.
- Contact visibility flags are displayed to authorised administrators so public and private contact records can be reviewed.
- The page is read-only. Regional settings and contact mutations must use a separate audited write workflow.
- Database field selections were checked against migration 018; no guessed contact columns are used.
