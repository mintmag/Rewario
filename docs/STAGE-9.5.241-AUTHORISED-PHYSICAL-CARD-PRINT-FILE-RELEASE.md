# Stage 9.5.241 — Authorised physical-card print-file release

- Adds a dedicated permission for Super Admin and Fulfilment Manager.
- Requires a recent (15-minute) successful transactional pre-print gate.
- Rechecks current paid-order status, latest approved revision, sender approval, internal production approval and stored PDF byte-integrity state.
- Records an append-only release event with staff identity, gate event, artifact digest and request correlation ID.
- Issues a private Supabase Storage signed download URL with a 60-second lifetime only after server-side authorisation.
- The admin downloads and prints the PDF through the authorised workstation. No printer dispatch or unattended printing is enabled.
- This release path does not create the PDF. A trusted production converter and its attestation are still required before an artifact can exist and pass registration.
