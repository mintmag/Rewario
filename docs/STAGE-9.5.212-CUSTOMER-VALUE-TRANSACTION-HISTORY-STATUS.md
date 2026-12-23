# Stage 9.5.212 — Customer value transaction history and status experience

This stage improves the customer-facing airtime/data purchase history without enabling purchases or changing provider settlement behaviour.

## Changes
- Added a manual refresh control to the history page.
- Added explicit explanations for successful, processing, reserved, unknown, refunded and failed states.
- Shows a short transaction reference and a recorded completion time when the server supplies one.
- Adds a safe date formatter and ignores malformed timestamps rather than displaying invalid dates.
- Prevents stale overlapping page loads from overwriting a newer result.
- Keeps status requery available only for unresolved states; the UI warns customers not to repeat a purchase while an outcome is unknown.
- Masks Nigerian mobile numbers in the server response for local, 234 and +234 formats.
- Preserves authenticated owner filtering in the history endpoint and the session sign-out guard.

## Transaction integrity boundary
The customer interface displays the state returned by the trusted backend. It does not infer success from a request being accepted, a page refresh, or a provider timeout. An unknown outcome remains unknown until the backend records a confirmed provider result. A customer can only request a status check for their own transaction.

No purchase endpoint, payment collection, provider live activation, database migration or production deployment is introduced in this stage. CI verification must be checked against the latest commit before treating the stage as passed.
