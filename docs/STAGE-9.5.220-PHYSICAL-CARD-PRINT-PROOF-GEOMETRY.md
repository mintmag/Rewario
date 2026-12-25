# Stage 9.5.220 — Physical Card Print-Proof Geometry and Content Safety

## Implemented

- Added a pure print-proof geometry module that calculates trim size, bleed canvas, safe area and pixel dimensions from a trusted print specification.
- Enforces bounded physical dimensions, 3 mm bleed when required, safe-margin limits and 150–600 DPI output (300 DPI default).
- Added proof-content validation for front, inside and back panels, Unicode normalisation, control-character rejection and field-length limits.
- A recipient portrait marked as required cannot enter a proof unless it is independently approved and sanitised.
- Added Deno regression tests for geometry, invalid specifications, content safety and portrait gating.

## Important boundary

This stage establishes the print-production geometry and content contract only. It does not claim to create a final visual proof, approve a proof, create a print job or send files to a printer. Existing `surprise_print_jobs` and `surprise_print_revisions` provide production/revision records; the next implementation must bind a compositor to those records and keep every proof revision immutable.

The portrait access endpoint remains internal to a trusted renderer. Customer browsers do not receive the renderer secret or private portrait object path. Print dispatch remains disabled pending a complete proof renderer, sender approval and production-provider approval.

## Verification and release boundary

The previous CI run exposed two validation defects: the portrait moderation SQL smoke test used a six-argument RPC signature although the migration defines seven arguments, and the sanitizer checksum passed a generic typed-array buffer to Web Crypto. Both were corrected in separate commits. Their rerun is in progress.

No hosted Supabase migration was applied, no Edge Function was deployed, and no print provider was contacted.

## Stage 9.5.223 correction

The approved card family is a single 600 × 840 SVG artwork (5:7 portrait). The customer preview and recipient reveal use separate front/inside/back views in that same portrait geometry. Print trim must match the artwork ratio within the defined tolerance. The proof geometry rejects incompatible landscape/square trim ratios and exposes proportional placement that cannot stretch the artwork. Supplier-confirmed physical dimensions remain authoritative; no trim size is invented.
