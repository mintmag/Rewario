# Stage 9.5.228 — Private Physical Card Proof Generation

## Implemented

- Added the authenticated `generate-physical-card-proof` Edge Function.
- Requires the dedicated physical-card catalogue administration permission and rate limits proof creation.
- Accepts only a print-job UUID and bounded personalisation fields. It does not accept arbitrary artwork URLs, storage paths, trim dimensions or caller-supplied approval state.
- Loads the trusted print specification and order from the database. The order must be paid, include a physical card, remain eligible for fulfilment, and use an active production-ready specification.
- Uses the trusted signature-card renderer for the canonical front, inside and back artwork. An optional portrait is passed only through the audited physical-print-proof access purpose.
- Calculates the printer-confirmed trim, 3 mm bleed (when required), safe area and 300-DPI geometry. The artwork remains proportionally scaled; no stretch or crop is introduced.
- Creates one private review SVG sheet showing the canonical front, inside and back faces, with trim/crop and safe-area guides. Artwork is placed proportionally without stretching. It is explicitly a proof sheet, not the production artwork or final print PDF.
- Stores the artifact in a private, non-overwritable Storage bucket and creates a new `surprise_print_revisions` record with the immutable revision hash.
- Sets the job to awaiting approval and keeps approval pending. It does not enqueue, approve, export or dispatch a print job.

## Security and lifecycle boundaries

- Requires authenticated staff with `manage_physical_card_catalogue`; service-role access is only used after permission checks.
- Proof files are private and use unique revision-specific object keys with `upsert: false`.
- Every revision is append-only. A changed message, portrait, artwork or print specification must produce a new revision and a new approval.
- The optional portrait is never read from a caller-provided URL or path; the trusted renderer obtains it through the audited 45-second portrait-access endpoint.
- Sender approval and internal quality approval remain separate subsequent workflows. Printer dispatch remains disabled until those approvals are bound to the exact revision digest.
- Recipient envelope reveal remains untouched: the actual 5:7 card must visibly emerge from inside the opened envelope before moving into the reading scene.

## Limitations

- The review artifact is SVG. This stage does not claim to generate a print-ready PDF, ICC-managed CMYK output, embedded fonts, or production-ready imposition.
- The storage bucket is created privately by the server on first use. Database revision persistence relies on the existing printing migration schema.
- No hosted migration, Edge Function deployment, secret provisioning, sender notification or printer dispatch was performed.
- Deno tests were added but have not been executed in this environment.
