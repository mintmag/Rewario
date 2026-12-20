# Stage 9.5.65 — Safe Customer Authentication Error Messaging

## Scope
Customer authentication screens now translate known Supabase Auth error codes into controlled, user-safe messages. Unknown provider errors use an action-specific fallback rather than rendering raw provider messages or internal diagnostics into the page.

## Changes
- Added `js/auth-errors.js` with an allow-list of recognized authentication error codes and safe action fallbacks.
- Updated `js/auth-ui.js` to use the mapper for login, signup, password-reset request and password-update failures.
- Added `js/auth-errors.test.js` covering recognized codes, unknown provider errors and malformed input.
- Added the test to the shared Deno regression workflow.

## Security notes
- Provider `message`, `details`, `hint`, stack traces and arbitrary error objects are not displayed.
- Existing form messages continue to be inserted with `textContent`.
- This is presentation-layer error sanitization, not an authorization control. Supabase Auth, database RLS and server-side permission checks remain authoritative.
- No credentials, provider secrets or user data are added to browser code.

## Validation
The shared workflow runs the new Deno test and syntax-checks browser JavaScript. Results should be read from the GitHub Actions run for the commit containing this stage.

## Operational boundary
No live Supabase project changes, migrations, provider activation, secret configuration or deployment were performed.
