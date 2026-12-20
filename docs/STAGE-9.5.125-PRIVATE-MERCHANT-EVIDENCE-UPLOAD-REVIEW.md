# Stage 9.5.125 — Private Merchant Verification Evidence Upload and Review

## Delivered

- Added migration `063_marketplace_merchant_evidence_upload_review.sql`.
- Created the private Storage bucket `rewario-merchant-verification-private`.
  - Public access is disabled.
  - Bucket size limit is 10 MB.
  - MIME allowlist is PDF, JPEG, PNG and WebP.
  - No `anon` or `authenticated` Storage object policies are created.
- Added short-lived, idempotent upload sessions bound to one verification case, one staff uploader, a canonical request hash, a random object path, expected size, MIME type and SHA-256.
- Added service-role-only atomic database RPCs to create upload sessions, finalize evidence metadata and record evidence review decisions. Direct service-role table writes for onboarding, case, evidence and upload-session records are revoked; the Edge Function reads metadata while mutations pass through the audited RPCs.
- Added authenticated Edge Function `admin-merchant-verification-evidence`.
  - Requires a valid Rewario user JWT and the existing global `manage_marketplace` permission.
  - Accepts bounded raw file uploads and validates actual file signatures, size, MIME type and SHA-256 before storing.
  - Uploads only to the private bucket using the server-side service-role client.
  - Does not accept client-supplied storage paths.
  - Supports idempotent retries after a storage upload succeeded but database finalisation was interrupted.
  - Lists evidence metadata and issues 60-second signed download URLs only to authorised staff.
  - Records evidence acceptance/rejection with an immutable administrative audit event.
- Added a merchant evidence workspace to `/admin/merchants/` for loading a case by UUID, uploading documents, opening short-lived private download links and accepting/rejecting submitted evidence.
- Added explicit CORS preflight allowlisting for the evidence request headers and regression tests for allowed/denied headers.
- Finalisation locks the verification case before the upload session, matching session creation lock order and avoiding retry deadlocks.
- Added CI checks for bucket privacy, MIME/size constraints, upload-session idempotency, RPC execution boundaries, uploader/reviewer separation and audit events.

## Security and state boundaries

- Merchant evidence is not returned by customer marketplace catalogue endpoints.
- Storage object paths and signed URLs are never stored in customer-facing records or exposed to public clients.
- Uploading evidence moves an open case into `under_review`; it does not verify, approve, activate or sign an agreement for a merchant.
- The uploader cannot review the same evidence item.
- An accepted evidence item does not automatically approve the merchant.
- Existing global `manage_marketplace` permission is reused for this initial staff workspace. A later RBAC stage should split evidence upload, evidence review, verification decision, agreement management and activation into distinct scoped permissions.
- The API performs file-signature validation but does not yet run antivirus, malware sandboxing, OCR or document authenticity verification. Human due diligence remains required.
- Expired or interrupted upload sessions can leave private orphaned objects; they are inaccessible to clients and require a scheduled retention/cleanup worker in a later operations stage.

## Not delivered in this stage

- Merchant verification approval/rejection and maker-checker workflow.
- Agreement drafting, signing, expiry and activation.
- Merchant/store self-service or public partner portal.
- Automated malware scanning or authenticity checks.
- Production migration or Edge Function deployment.

## Verification

The clean Supabase bootstrap workflow, including the Stage 9.5.125 SQL smoke test, passed on commit feee45acd40a21503f397ee7ffcaf1db6f4a8066 (run 50660250600). The run applied all 63 migrations and passed the full regression suite, including the private evidence bucket, atomic-only write privileges, idempotency, reviewer separation and audit checks. No production Supabase project, live Storage bucket, Vercel deployment or merchant data was changed.