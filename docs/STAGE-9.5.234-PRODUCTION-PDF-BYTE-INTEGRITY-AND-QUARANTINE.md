# Stage 9.5.234 — Production PDF Byte Integrity Verification and Quarantine

## Implemented
- Added a dedicated staff permission for verifying registered production PDFs.
- The authenticated Edge Function reads the exact object from the private production bucket and computes SHA-256 over the downloaded bytes. It does not rely on the converter's earlier attestation for this re-check.
- The database compares the observed digest to the immutable registered digest, records an append-only event and updates a private integrity state.
- Any digest mismatch places the artifact in quarantine. Quarantine is sticky: a later matching read cannot silently restore it.
- Integrity state and event tables have RLS enabled and direct access revoked. The database RPC independently rechecks staff permission.
- The endpoint returns no file bytes, signed URL or storage path.

## Operational boundary
This stage verifies byte integrity only. It does not parse PDF page geometry, inspect embedded fonts or ICC profile bytes, or dispatch to a printer. A quarantined artifact requires a separately authorised investigation and explicit release workflow; it must not be printed.

## Deployment and verification
Migration 103 and the Edge Function are committed as code only. No hosted migration or Edge Function deployment was performed. Deno and database smoke tests have not been executed in this environment.
