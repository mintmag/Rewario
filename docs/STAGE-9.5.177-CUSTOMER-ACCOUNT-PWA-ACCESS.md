# Stage 9.5.177 — Customer Account Service PWA Access

## Completed
- Added shared PWA service-worker registration to the Rewario Credit and Rewards account pages.
- Ensured both signed-in account pages carry the private-page no-index directive.
- Added regression tests to preserve each page's private indexing policy, page controller and PWA registration.

## Customer experience
Customers can reach their Rewario Credit and Rewards pages as part of the same installable Rewario experience.

## Security and scope
- Account pages remain protected by their existing authentication checks.
- Search-engine directives do not replace authentication or authorisation.
- No account information is added to the public service-worker shell cache.
- No database migration, provider activation, payment collection or production deployment was performed.
