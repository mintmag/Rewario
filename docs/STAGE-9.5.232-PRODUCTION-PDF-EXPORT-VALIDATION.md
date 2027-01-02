# Stage 9.5.232 — Production PDF Export Validation and Private Registration

## Implemented
- Added a strict production-export attestation contract for a two-page folded-card PDF: an outside spread (back panel + front panel) followed by an inside spread (recipient portrait/dedication panel + sender message panel).
- Requires CMYK output, a named and SHA-256-identified ICC profile, a PDF output intent, embedded fonts, vector artwork, 300 DPI, 3 mm bleed, exact configured panel trim dimensions, two-spread dimensions, centre-fold position and three source-artwork digests.
- Verifies the PDF header, end marker, size limit and actual SHA-256 against the trusted converter's attestation.
- Requires a second, independent HMAC-SHA256 signature over the canonical attestation payload, using `REWARIO_PRODUCTION_EXPORT_ATTESTATION_SECRET`; callback authentication and attestation integrity are separate secrets.
- Added a secret-protected converter callback. The PDF is stored in a private-only storage bucket under a revision-specific immutable path.
- Added migration 101 with an RLS-protected, non-public artifact registry and a transactional RPC. The RPC rechecks paid order, active print stock, latest revision, sender approval, internal production approval and the exact approved content hash while locking the relevant records.
- Duplicate artifact registration for the same revision is prevented. Direct table access is revoked.
- Added unit, source-regression and SQL smoke tests.

## Important validation boundary
The Edge Function verifies the PDF byte envelope and digest and cryptographically verifies the converter's signed attestation; it does not independently parse every PDF object or independently inspect embedded ICC profile bytes, font subsets or rendered page geometry. Those technical claims are supplied by the separately trusted converter under a shared secret and stored as its attestation. The converter must therefore be a controlled, audited service. The converter callback secret and the independent attestation HMAC secret must both be provisioned in the production secret store before accepting any real PDF. A later production deployment must add converter integration tests against actual PDFs and printer-specific ICC profiles before this is treated as a validated print pipeline.

## Release boundary
A registered PDF is a private production artefact bound to the exact approved revision. It does not change the job to queued, does not expose a public URL, does not notify a printer and does not dispatch printing. The separate production approval gates remain mandatory. No printer API or manufacturing integration is enabled.

Each folded panel retains the canonical 600 × 840 (5:7) proportion. The PDF contains two landscape spreads, each two panels wide: outside = back + front; inside = recipient portrait/dedication + sender message. The fold is exactly at the centre line. Panel trim is the configured card width/height; spread dimensions include 3 mm bleed on all outer edges. The recipient card must still visibly emerge from inside the opened envelope; the landing-page envelope remains closed.

## Deployment and verification
Migration 101 and the callback are code-only. No hosted migration, bucket creation, secret configuration, converter deployment or printer dispatch was performed. Deno and database smoke tests are committed but remain unexecuted in this environment.
