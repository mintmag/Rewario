# Stage 9.5.87 — Recipient bearer-token storage hardening

## Change

The recipient gift reveal page previously wrote the short-lived reveal-session and redemption-session bearer tokens into `sessionStorage`. Those values were scoped and time-limited by the server, but any script executing in the same origin could read browser storage. The reveal token was not subsequently used by the page after being written.

The recipient page now keeps the redemption bearer token only in the live JavaScript module state. It no longer writes or reads reveal/redemption access tokens from `sessionStorage` or `localStorage`.

## Recipient experience

- The recipient still enters the reveal PIN to open the gift.
- The recipient still enters the separate redemption secret before redemption options or history become available.
- After a page reload, the recipient must re-enter the redemption secret to establish a new short-lived redemption session.
- The gift's reveal PIN and redemption secret are never persisted by the page.
- A fully redeemed gift can still be used to authorise a session for reviewing prior redemption history; it cannot create new value reservations when no value remains.
- The existing tab-local idempotency key for retrying an order remains separate from bearer credentials. It is not an access token or redemption secret.

## Security boundary

This reduces exposure from browser-storage extraction and stale credentials left in a tab's storage. It does not make an active page immune to cross-site scripting: an attacker executing script in the live page could still act with in-memory authority. Content Security Policy, output encoding, dependency hygiene, server-side rate limits, short session expiry, and secure backend authorization remain necessary.

The backend remains authoritative:
- reveal PIN verification and redemption-secret verification are separate;
- reveal and redemption sessions have distinct scopes;
- session tokens are hashed before database storage;
- redemption orders require a live redemption-scoped session;
- requested value is reserved atomically;
- ledger debit occurs only after trusted fulfilment;
- recipient history returns a restricted public projection.

## Regression tests

`js/gift-reveal-security.test.js` checks that recipient bearer tokens are not persisted in browser storage, that a reload requires re-authorisation, and that fully redeemed gifts can still access prior request history after a fresh secret check.

The shared GitHub Actions workflow now runs this regression test and grants Deno read access to the browser script fixture.

## Validation

The shared workflow passed on commit `da44d5c147b65e76ad830ba6ea721a5b5d2810cf`:
- shared-module type-check passed;
- Edge Function entry-point type-check passed;
- browser JavaScript syntax checks passed;
- shared infrastructure and recipient token-storage regression tests passed.

This is a source/test validation result. It is not a production penetration test or a live Supabase integration test.

## Release boundary

No migration, live database operation, payment provider call, merge, or production deployment was performed.
