# Stage 9.5.176 — Customer Profile Page Protection and PWA Access

## Completed
- Added a no-index policy to the signed-in customer profile page.
- Registered the shared progressive web app service worker from the profile page.
- Added regression coverage for the private-page indexing policy, PWA registration, profile controller, passkey control and profile preferences.

## Customer experience
Customers can continue to manage their profile and passkey from the account area, with the same installable Rewario experience available on supported devices.

## Security and scope
- The profile page remains behind authenticated account access.
- The no-index directive discourages search engines from indexing private account content; it is not an access-control mechanism.
- No account data is added to the service-worker shell cache.
- No database migration, payment action, provider activation or production deployment was performed.
