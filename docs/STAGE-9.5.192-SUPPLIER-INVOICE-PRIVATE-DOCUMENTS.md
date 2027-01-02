# Stage 9.5.192 — Private supplier invoice documents

## Delivered scope

- Adds a private, PDF-only Supabase Storage bucket with a 10 MB limit.
- Adds private invoice-document metadata containing the supplier/invoice association, original filename, file size, SHA-256 digest, storage path, uploader, review status and reviewer decision.
- Adds a supplier-authenticated upload endpoint. Uploads are streamed with a hard byte limit, PDF signature checked, hashed, and stored under a supplier- and invoice-scoped object path.
- Adds finance-authorised reviewer access through 60-second signed download links. Link issuance is written to the supplier activity audit trail.
- Adds verify/reject decisions with required rejection notes and an independent-review control: the uploader cannot review their own document.
- Adds a database-enforced approval gate. The latest uploaded supporting PDF must be verified before an invoice can be approved. A corrected later upload can replace a previously rejected document as the latest review candidate.
- Adds supplier portal upload/status controls and Rewario finance reviewer document controls.
- Adds Deno regression coverage and a clean-bootstrap SQL security smoke test.

## Security boundaries

- The bucket is not public. Storage object policies are service-role only; browser clients never receive service-role credentials.
- Supplier access is checked against active supplier membership and invoice ownership on every upload.
- Finance review requires the current global `review_suppliers` permission in the database function.
- Signed URLs are short-lived and are not stored in invoice metadata.
- Upload and review activity is audited.
- Invoice approval remains a separate finance action and is blocked unless the latest uploaded PDF has a verified status.

## Verification status

The source changes and CI gates are committed on `feat/supplier-finance-admin-controls` under PR #74. They have not been deployed or applied to production. GitHub Actions results must be observed before treating the stage as verified. The current Vercel check reports a build-rate-limit failure, which is separate from the database and Deno regression gates.
