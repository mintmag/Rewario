# Stage 9.5.216 — Private Recipient Portrait Sanitisation Worker

## Delivered

- Added `supabase/functions/_shared/recipient-portrait-sanitizer.ts` using the pinned pure-TypeScript ImageScript package (`jsr:@matmen/imagescript@4.4.2`).
- Added the internal `supabase/functions/process-recipient-portrait/index.ts` worker. It authenticates with a dedicated high-entropy secret and processes one queued image per invocation.
- The worker atomically claims jobs through `public.claim_recipient_portrait_processing_job(uuid)`, which is executable only by `service_role`.
- The decoder is capped at 16 megapixels and one thread. It rejects animated containers and malformed images, applies EXIF orientation, re-encodes to WebP with an empty metadata payload, and caps the derivative edge at 2,400 pixels and output size at 6 MiB.
- The sanitized derivative is stored in the same private bucket. The original remains private in quarantine for controlled retention and moderation.
- The asset is set to `processing_status = ready` but `moderation_status = pending`. The worker does not publish, sign, render or print the image.
- Added sanitiser tests, SQL access-boundary checks, JWT/secret configuration and shared CI coverage.

## Safety and operational boundaries

- The customer forms are not connected to this endpoint yet.
- The upload and worker functions have not been deployed; the migration has not been applied.
- A successful sanitisation is not a moderation approval. There is no recipient or staff image access until a separate moderation decision workflow and audited signed-access path are implemented.
- The worker is not scheduled. It must be invoked by a controlled internal scheduler only after deployment and secret configuration.
- No Vercel deployment result proves Supabase Edge Function deployment; those are separate systems.

## Next stage

Build the staff moderation queue and maker-checker review workflow. It must use Rewario permissions, prevent an uploader from approving their own portrait, record immutable audit events, and keep media private on every failed or incomplete transition.
