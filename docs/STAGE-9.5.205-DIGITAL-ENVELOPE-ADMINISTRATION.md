# Stage 9.5.205 — Digital Envelope Administration

## Scope
The global gift-operations administration workspace manages the private digital-envelope collection. Rewario Signature remains the built-in fallback until approved catalogue artwork is uploaded and a design is published.

## Capabilities
- Create a draft with a unique code, customer-facing name and description.
- Edit draft metadata only. Published designs are immutable through this workflow so existing gift snapshots remain stable.
- Upload PNG, JPEG or WebP artwork up to 15 MB to the private `rewario-digital-envelopes-private` bucket.
- Supported roles: exterior, flap, seal, interior, preview, texture and decoration.
- Preview artwork using short-lived signed URLs. Storage paths are never returned to the browser.
- Publish only after exterior, flap, seal and preview assets exist and the renderer configuration passes the strict schema validator.
- Archive a published design to prevent new selection. Previously created gifts retain their stored design snapshot.

## Security
- Every request requires a verified Supabase Auth access token and the global `manage_gift_operations` permission.
- Requests are rate limited by authenticated user and request IP.
- Uploads validate file size, declared MIME type and file signature before storage.
- The storage bucket remains private; browser roles have no storage read/write policy.
- Administrative mutations create an `audit_logs` record.
- Renderer configuration is an allow-listed JSON contract. Arbitrary HTML, CSS, scripts and remote asset URLs are not accepted.
- Physical Surprises continue to use their separate physical-card catalogue.

## Operations
1. Open `/admin/digital-envelopes/` using the global administrator account.
2. Create a draft using a unique lowercase code.
3. Upload the approved exterior, flap, seal and preview artwork. Additional layers are optional.
4. Review the private preview and confirm the seal uses the approved integrated Rewario ribbon-R mark.
5. Publish. The server blocks publication if any required layer is absent.
6. The authenticated customer catalogue returns only published, active digital-gift designs with short-lived signed asset URLs.

## Current content state
No artwork is seeded by this release. Do not fabricate or publish sample assets. The Rewario Signature fallback remains available until the brand-approved envelope artwork is supplied.
