# Stage 9.5.267 — Verified Communications Customer Matching

## Delivered
- Added an audited identity-link record for communications conversations.
- Added a staff-only Edge Function and explicit Support Desk action for a WhatsApp conversation.
- Matching is performed only against the provider's normalized WhatsApp sender ID and a Supabase Auth account whose phone_confirmed_at is populated.
- Provider display names, contact metadata, and editable profiles.phone_e164 are not used as identity evidence.
- The database operation independently checks that the actor is a global Super Admin or is assigned to the conversation personally/through an active support team.
- The link is committed atomically with an append-only identity event.
- The audit stores a keyed HMAC fingerprint of the provider sender identifier, not the raw number.
- The browser cannot call the database RPC or read/write identity-link audit records.
- The staff action asks for confirmation before requesting a match. A non-match leaves the conversation unlinked.

## Deliberate boundaries
- This stage does not create an OTP flow or send an OTP. It relies on the existing Supabase Auth phone-confirmation evidence; it does not claim to verify a phone that has not already been confirmed.
- Email identity matching is disabled until a trusted inbound email provider path and its sender-authentication policy are implemented.
- A provider display name or a manually edited profile contact field cannot link an account.
- Conflicting existing identity links are rejected for manual review; this stage does not silently relink accounts.
- Internal customer UUIDs and profile records are not returned to the inbox browser; only verified-link status is exposed.
- Individually assigned conversations are visible to the assignee and team leads; unassigned team-queue conversations remain visible to active team members.

## Release boundary
- Added migration 20261229020000_verified_communications_customer_matching.sql.
- Full local bootstrap contract is updated to 118 migrations.
- Added SQL smoke, production post-deploy smoke and architecture regression coverage.
- The migration and Edge Function remain on the unmerged feature branch until CI and release approval.
- No production migration or Edge Function deployment has been performed.
