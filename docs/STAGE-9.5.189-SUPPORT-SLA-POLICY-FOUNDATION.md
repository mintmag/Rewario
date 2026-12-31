# Stage 9.5.189 — Support SLA policy foundation

## Delivered

- Private support SLA policy definitions with optional country/state/city, ticket category and minimum-priority matching.
- Private ticket SLA snapshots that preserve the policy and deadlines selected when a ticket is created.
- Most-specific matching policy selection, with deterministic tie-breaking.
- First-response and resolution deadline snapshots use calendar minutes.
- Existing ticket milestones are mirrored into the snapshot when staff first respond or resolve a case.
- RLS and direct client access are denied; only the trusted service role has read access to the private SLA tables. Ticket triggers own snapshot writes.

## Important scope boundaries

- No default policy is seeded. Until an authorised policy-management workflow activates a policy, new tickets have no SLA snapshot.
- Editing or deactivating a policy does not rewrite existing ticket deadlines.
- Calendar time is used; regional opening hours and holidays are not yet applied.
- Breach timestamps are reserved but no scheduler or automatic breach monitor is enabled in this stage.
- Pause/resume accounting, breach notifications, policy administration UI and automatic escalation integration remain follow-up work.

This migration is schema-only and is validated by the clean local Supabase bootstrap; it does not alter the hosted project.
