# Stage 9.5.134 — Supplier verification evidence intake and review

## Delivered in the feature branch

- Migration `070_supplier_verification_evidence_upload_review.sql` creates a dedicated private Storage bucket limited to PDF, JPEG, PNG and WebP files up to 10 MB.
- Supplier evidence metadata and upload-session tables have RLS enabled. Browser roles have no table access; the service role has read-only table access. Writes occur through fixed-search-path SECURITY DEFINER RPCs.
- Upload sessions are idempotent and bind the verification case, uploader, evidence category, file name, MIME type, byte length and SHA-256 hash.
- The authenticated Edge Function checks Rewario supplier permissions, enforces rate limits, reads the upload as a bounded stream, validates file signatures and hash, stores files server-side, and finalises metadata atomically.
- Evidence download URLs are signed for 60 seconds and are returned only to authenticated administrators with supplier-governance access.
- Independent reviewers can accept or reject submitted evidence. The uploader cannot review their own evidence.
- Upload and review actions append immutable supplier activity events and central administrative audit records.
- Evidence acceptance does not verify the supplier, sign an agreement, grant supplier portal access or activate procurement.
- The supplier administration workspace now has a case evidence panel, upload control, evidence status list, short-lived download links and independent review controls.
- CI now type-checks the new Edge Function and runs the supplier evidence SQL smoke test as part of the clean migration bootstrap.

## Verification boundaries

- The complete Deno shared infrastructure workflow passed its shared-module, Edge Function type-check, browser JavaScript syntax-check and regression-test steps on the change set.
- The corrected 70-migration clean Supabase bootstrap and supplier evidence SQL smoke test passed in CI run `50749892258`, including the production release smoke contract. Shared Edge/type checks and browser syntax checks also passed in the shared workflow.
- No production database migration, live Storage bucket, deployment or supplier record was changed.

## Next supplier governance stages

1. Supplier maker-checker verification decisions (separate from evidence review) — implemented in Stage 9.5.135; awaiting CI verification.
2. Supplier agreement issuance, signature verification, expiry and termination.
3. Supplier activation and tenant portal access gates.
4. Supplier offer submission, procurement quotation and Rewario purchase approvals.
5. Supplier catalogue import, product mapping, inventory sync and review.
