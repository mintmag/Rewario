# Stage 9.5.129 — Merchant portal identities, invitations and team access

## Delivered

- Added migration 067 with private merchant membership, invitation and append-only merchant activity tables.
- Added five merchant-side roles: merchant owner, merchant administrator, catalog manager, store manager and viewer. A merchant can have only one active owner.
- Rewario Super Admin can issue the initial owner invitation only after the merchant is active, independently verified and has a signed agreement. The merchant owner can invite administrators and operational team members; a merchant administrator can invite catalog, store and viewer roles only. Merchant users cannot appoint another owner or approve/publish their own marketplace listings.
- Invitation tokens contain 256 bits of cryptographically random entropy. Only a SHA-256 hash is stored. The plaintext token is returned once, expires after 72 hours, can be revoked while pending and is accepted only by a signed-in account whose email is verified and exactly matches the invited address.
- Invitation acceptance is atomic and safely replayable by the same account. The invitation cannot be accepted by a different account or reused after revocation/expiry.
- Added append-only merchant activity events for invitation creation, acceptance and revocation. Activity records are immutable and do not contain raw invitation tokens.
- Enabled RLS and revoked direct anon/authenticated access and direct service-role writes to all new tables. Server-only atomic RPCs use SECURITY DEFINER with fixed empty search_path and service-role-only execution.
- Added the authenticated staff owner-invitation action to the merchant governance register. The one-time token is displayed once for delivery through a verified private channel; no email provider is configured or invoked by this stage.
- Added the tenant-scoped partner portal at /merchant-portal/, with merchant account selection, role-aware team invitations, team register and a read-only view of the merchant's stores and product listings. Invitation recipients accept access at /merchant-portal/accept.html after signing in with the matching verified email.
- Merchant portal APIs verify the caller's membership for the requested merchant before returning any tenant data. Procurement suppliers, wholesale costs, internal SKUs and other merchants' data are not exposed.

## Boundaries and remaining work

- No merchant users, invitations or membership records have been seeded. Rewario must first invite the verified primary merchant contact.
- Invitation delivery is manual and out-of-band. Rewario does not send invitation emails or WhatsApp messages yet. The token must be sent only to the intended verified contact and must not be posted publicly.
- The portal is read-only for stores and listings in this stage. Merchant-submitted store edits, product listing changes, CSV/feed catalogue imports, inventory synchronisation and availability refresh remain future stages. Changes continue to require Rewario review and publication approval.
- Member role changes, membership suspension/reactivation, ownership transfer and self-service account recovery are not yet included.
- No production migration, deployment or live invitation was performed.

## Verification

The 67-migration clean bootstrap, Stage 9.5.129 SQL smoke test and production release smoke contract passed in CI run 50676465195. Shared Edge Function type checks and browser JavaScript syntax checks passed in run 50676724161. SEO, database/storage and notification controls also passed in runs 50676724146, 50676724143 and 50676724152 respectively. No production migration, live invitation or deployment was performed.
