# Stage 9.5.266 — Communications Conversation Assignment

## Delivered
- Added private assignment history and append-only assignment events for inbound email and WhatsApp conversations.
- Added an atomic, service-role-only database operation for routing conversations to an active regional support team.
- Global Super Admin can route an unassigned conversation or move it between teams.
- An assigned team's active team lead can manage routing within that same team; team leads cannot take unassigned conversations or move them across teams.
- Optional individual assignment is accepted only for an active team member.
- Existing linked support-ticket geography is checked against the selected team's country/state/city scope.
- Added a staff-only assignment endpoint and team-routing controls in the Support Desk communications inbox.
- Staff inbox reads now require an explicit active conversation assignment to the staff member or one of their active teams. Global Super Admin retains global visibility.
- Added RLS, browser-role privilege revocation, a single-active-assignment constraint, SQL smoke coverage and architecture regression checks.

## Identity and privacy boundaries
- WhatsApp display names and phone numbers remain unverified provider metadata.
- Assignment does not link a conversation to a Rewario customer account.
- No phone-number matching, account merge, OTP challenge, or identity claim is performed in this stage.
- Conversation routing does not send replies, change support-ticket state, or grant access to unrelated customer records.

## Release boundary
- The migration is part of the unmerged feature branch and has not been applied to production.
- The assignment Edge Function has not been deployed.
- Meta webhook activation and provider secrets remain unconfigured.
- CI results for this stage must be read from the latest branch commit; no production activation is implied.
