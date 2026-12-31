# Stage 9.5.229 — Sender Physical Card Proof Review

## Implemented
- Added a sender-only proof review endpoint for paid Rewario Surprises orders containing a physical card.
- The sender can request a short-lived private preview URL for the latest submitted proof.
- Sender approval and revision requests are bound to the exact immutable revision content hash.
- A database transaction locks the print job, owning order and latest revision; it verifies sender ownership, paid status, physical-card inclusion, latest revision number, submitted state and exact digest before recording the decision.
- Revision requests require a meaningful note. Every decision creates an append-only review event.
- Sender review status is stored separately from internal production approval.

## Non-negotiable production boundary
Sender approval is not internal quality approval, print specification verification, production-file generation or printer authorisation. The endpoint does not change the print job to approved, enqueue a job, or dispatch to a printer. Any changed artwork or personalisation requires a new proof revision and a new sender decision.

## Deployment
Migration 099 and the Edge Function are code-only. They have not been applied to hosted Supabase or deployed. Deno/database tests and live sender-flow QA remain outstanding.
