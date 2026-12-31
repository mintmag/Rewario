# Stage 9.5.118 — Staff support queue foundation

## Delivered
- Added a dedicated staff support workspace at `/admin/support/`.
- Added a JWT-protected `admin-support-queue` Edge Function.
- The endpoint checks server-side `user_roles`, `role_permissions`, `user_permissions` and active regional support team membership.
- Only the single Super Admin receives platform-wide case visibility. Every support agent, including a globally assigned support-agent role, sees only cases actively assigned to that user or one of their active teams.
- Queue responses are no-store and rate-limited. The browser receives only the queue fields required for support work.
- Staff conversation view includes internal notes; the customer support API continues to filter internal notes out.
- Added the page to the admin navigation and included the function in Supabase JWT configuration and CI type-check scope.
- Corrected the full migration bootstrap smoke test from 58 to 60 migrations after the latest clean database reset successfully applied migrations 001–060 but the smoke assertion still expected 58.

## Explicitly not delivered in this stage
- Staff reply or internal-note write actions.
- Ticket assignment, reassignment or team management.
- Status/priority changes, escalation and supervisor approval.
- SLA timers, overdue alerts or support analytics.
- Secure attachment upload/download.
- Regional support contact management.
- WhatsApp, email, telephone or live-chat activation.
- Refunds, reversals, payment adjustments or manual fulfilment.

These actions must be implemented through separate authenticated Edge Functions and atomic, audited server-side operations. No direct browser table writes are permitted.

## Security boundaries
- The endpoint derives the actor from the verified Supabase JWT.
- It does not accept a user ID, role, permission or team ID from the browser.
- Non-global queue access is restricted through active assignment records.
- Internal notes are available only to authorised staff through this staff endpoint; the customer endpoint remains explicitly filtered.
- The page is noindex and no-store and contains no service-role credential.
- No live database, production deployment, provider or customer contact channel was changed or activated.

## Verification
- Shared CI type-checking and browser syntax checks are configured for the new endpoint/page.
- The migration bootstrap failure observed on the previous head was caused by the stale expected migration count (58); all 60 migrations applied successfully before the smoke check failed. The assertion is corrected and awaits a fresh CI run.
- This is a read-only staff queue foundation, not a complete support operation or production-ready support service.
