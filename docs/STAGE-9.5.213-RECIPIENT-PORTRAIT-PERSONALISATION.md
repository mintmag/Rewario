# Stage 9.5.213 — Recipient Portrait Personalisation Architecture

## Objective

Provide optional recipient-photo personalisation for both Rewario Gifts digital cards and Rewario Surprises physical cards. The same approved portrait and layout data should render consistently in the digital card and the print proof, while digital delivery and physical production remain separate fulfilment paths.

## Customer experience

- Add an optional "Personalise with a photo" step to both card creation journeys.
- Accept one recipient portrait per card in the first release. Multiple-photo collage layouts are deferred.
- Let the sender upload, replace, remove, crop and reposition the portrait before confirming the gift/card draft.
- Provide a live preview for the digital card and a print-aware preview for physical Surprises cards.
- Preserve the existing Rewario logo, ribbon-R seal, message hierarchy and luxury envelope/card design. Portrait placement must never obscure the brand mark, gift value/credentials, redemption instructions or message.
- Offer approved layout presets: framed portrait, circular portrait and editorial portrait panel. A no-photo layout remains the default.
- For corporate appreciation, allow the approved corporate identity (company name/logo) and optional appreciation title to coexist with the recipient portrait. Corporate brand elements must not replace or distort the Rewario mark.
- Photo personalisation is optional and must not block sending a conventional card.

## Upload and validation contract

- Allow JPEG, PNG and WebP image uploads only. Reject SVG, animated formats, executable content and files whose declared or detected type does not match.
- Enforce a configurable size limit (initial client-side ceiling: 8 MiB) and inspect actual image dimensions before upload.
- Reject corrupt, undecodable or excessively large images. Warn when a physical-print image is below the resolution required by the selected print specification; do not silently upscale and claim print quality.
- Strip unnecessary metadata (including EXIF location) during server-side image processing. Generate a normalised derivative for card rendering and a print derivative for production.
- Use a private object-storage bucket. Never store photo bytes or data URLs in gift/order database rows, browser local storage, analytics, logs or public URLs.
- Store only a private object key, content type, byte size, pixel dimensions, checksum, consent timestamp, processing status and selected layout in the authorised gift/order record.
- Use short-lived, purpose-scoped signed access for preview and authorised print workflows. Do not expose service-role credentials to the browser.
- Uploads must be tied to the authenticated sender and a valid gift/order draft. Enforce ownership again in the Edge Function; do not trust a client-supplied object key or recipient identity.
- Remove abandoned draft uploads and enforce retention/deletion rules after fulfilment, cancellation and applicable support/chargeback periods. A deletion job must remove both originals and derivatives.

## Consent and privacy

Before upload, require the sender to confirm that they have permission to use the recipient's photograph for the selected gift/card. Explain that a physical card portrait will be printed and delivered. The confirmation must not imply that the sender has verified the recipient's identity.
- Keep the consent record auditable and scoped to the gift/order.
- Do not expose recipient portraits in public gift links, search, merchant views or unrelated admin screens.
- Limit staff access to operational roles that need the image for print/quality-control; audit access and downloads.
- Provide a remove/replace action before final production approval. After approval, changes must create a new proof revision and invalidate the prior approval.

## Physical production safeguards

- Derive print-safe dimensions from the selected active print specification, bleed and safe margins.
- Display a resolution warning before order submission and include the portrait in the final print proof.
- Require customer proof approval before printing. A changed portrait or layout requires a new proof and approval.
- If no approved print-ready portrait derivative can be produced, block portrait printing and offer a no-photo card proof; do not block the whole order if the customer accepts the alternative.

## Security and abuse controls

- Validate file signature and decode server-side; never rely only on browser MIME or extension.
- Apply per-user upload rate and storage quotas, malware scanning where supported, image re-encoding, dimension/pixel limits and safe filename generation.
- Reject images that violate platform safety rules. Provide a report/review route for suspected misuse.
- Avoid using uploaded portraits for model training, face recognition, biometric identification or identity verification.
- Do not use facial recognition or infer sensitive attributes from the image.

## Integration points

- Digital Gifts: add portrait metadata to the gift draft only after the private upload has completed and the server has verified ownership and consent. Gift reveal renders the approved derivative using a short-lived authorised URL.
- Rewario Surprises: add portrait metadata to the physical card order draft and include the print derivative in the proof/print job. Keep it separate from voice/video media attachments.
- Corporate gifting: use the existing corporate account and sender-display governance; corporate logo and recipient portrait are separate assets with independent permissions.
- Admin: add controls for image-processing status, proof revision, access audit and retention/deletion. Admins must not be able to browse portraits without a job-related permission.
- Pricing: keep the basic photo upload free by default until print-cost analysis establishes whether physical photo printing warrants an explicit disclosed fee. Never add an undisclosed charge.

## Delivery sequence

1. Shared browser validation and accessible portrait preview.
2. Private upload endpoint and storage policy, with server-side decode/re-encode.
3. Digital gift draft integration and recipient rendering.
4. Physical order integration, print-resolution checks and proof revision workflow.
5. Corporate campaign support, admin access audit, retention/deletion jobs and regression/security tests.

This stage is an architecture specification. It does not activate a storage bucket, create a migration, enable payment, or send files to a print provider. Those changes must follow the code-first implementation sequence and be tested before migration.
