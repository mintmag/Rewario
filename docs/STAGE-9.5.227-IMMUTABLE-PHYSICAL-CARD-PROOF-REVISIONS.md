# Stage 9.5.227 — Immutable Physical Card Proof Revisions and Approval Binding

## Implemented

- Added a deterministic proof-revision record contract that binds a print job, sequential revision number, validated trim/bleed/safe-area geometry, validated card content, approved artwork digest, rendered proof digest, private artifact reference and generation timestamp.
- Canonical JSON ordering and SHA-256 produce a stable revision digest. Any changed content, geometry, artwork, rendered file, artifact reference or generation timestamp produces a different digest.
- Approval requires an authenticated reviewer UUID, a timezone-aware timestamp and an exact confirmation of the revision digest reviewed. A stale or changed proof cannot be approved using an earlier digest.
- Public URLs, traversal references and malformed digests are rejected. The artifact reference is an internal private-object key only.
- Deno regression tests cover deterministic hashing, immutable revision objects, stale approval rejection, invalid identities/timestamps, public URL rejection and digest validation.

## Production safeguards

- This stage defines the immutable record and approval-binding contract; it does not write database records, create a PDF, issue a signed download URL or send a file to a printer.
- The next server workflow must store each revision as a new private object and append a matching revision row; it must never overwrite a previously reviewed proof.
- Sender approval and any required internal quality approval must both reference the same exact revision digest. A content edit requires a new revision and renewed approval.
- Print queue insertion remains blocked until the backend verifies payment/order eligibility, the required approval records, the current approved digest and production-stock availability.
- The recipient reveal acceptance remains unchanged: the actual 5:7 card must emerge from inside the opened envelope before the same card moves into the reading scene.
- No hosted Supabase migration, Edge Function deployment, secret provisioning or printer dispatch was performed.

## Verification

Deno tests were added but have not been executed in this environment. Hosted migration and deployment remain intentionally deferred.
