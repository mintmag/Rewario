# Stage 9.5.150 — Media lifecycle regression coverage and customer copy

## Customer-facing copy

- Replaced internal catalogue-state terminology on the physical Surprise ordering page with clear customer language.
- The customer sees whether card designs are available, not internal publication workflow wording.

## Test workflow coverage

- Added the expired gift-media cleanup Edge Function and lifecycle documentation to the shared infrastructure test workflow path filters.
- Changes to the cleanup worker will now trigger the same regression workflow as the gift-media upload and recipient playback functions.

## Scope boundary

The current recording and inline playback implementation is for Digital Gifts. The shared database model already recognises physical surprises and corporate gifts, but their own context-specific upload, authorisation, playback and lifecycle endpoints must be implemented before those services can accept media. No unsupported promise is displayed to customers.

## Safety

No production migration, deployment, scheduler activation or media deletion was performed by this stage.
