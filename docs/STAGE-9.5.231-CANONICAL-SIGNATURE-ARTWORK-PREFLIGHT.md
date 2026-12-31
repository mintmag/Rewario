# Stage 9.5.231 — Canonical Signature Artwork Preflight

## Implemented
- Added a renderer-independent preflight for the three canonical Rewario signature-card faces.
- Requires the exact 600 × 840 viewBox and 5:7 portrait ratio; no stretching, cropping or artboard substitution is accepted.
- Rejects malformed SVG, active content, event handlers, external entities, remote resources and unapproved linked images.
- Reports the one known dependency on the back face (the trusted Rewario light logo) so the renderer can embed it before composition.
- Produces a deterministic SHA-256 digest for each exact source artwork and reports SVG filters/font fallback as production-conversion warnings.
- Added regression coverage against the repository's actual front, inside and back SVG files.

## Non-negotiable release boundary
A passing preflight is an artwork-source QA result only. It is not a print-ready PDF, CMYK conversion, ICC colour-profile validation, font-outline check, physical stock calibration, proof approval or printer release. Every print job must still pass sender approval and independent internal production approval for the exact immutable revision. No printer queue or dispatch is enabled by this stage.

The recipient experience remains unchanged: the actual 5:7 card must visibly emerge from inside the opened envelope before it enters the full-size reading scene. The landing-page envelope remains closed.

## Deployment and verification
Code-only. No migration, Edge Function deployment, production artwork replacement or printer dispatch was performed. Deno tests were added but could not be executed in the current environment.
