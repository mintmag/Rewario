# Stage 9.5.194 — Private supplier payment evidence and independent verification

## Delivered implementation

- Added the private `rewario-supplier-payment-evidence-private` storage bucket. It accepts PDF, JPEG, PNG and WebP files up to 10 MB.
- Added `supplier_procurement_payment_evidence` metadata with supplier/invoice association, external payment reference, amount, currency, SHA-256, private storage path, review state, uploader and reviewer.
- Added authenticated finance-only upload and review through `supplier-payment-evidence`.
- Uploads validate declared MIME type against file signatures, enforce the byte limit, sanitize filenames, use UUID object paths and hash the exact bytes.
- Finance reviewers receive 60-second signed links. Link issuance is audited. The evidence is never made public or directly readable by client roles.
- Maker-checker is enforced in PostgreSQL: the uploader cannot verify or reject their own evidence.
- A database trigger blocks insertion of a supplier payment unless a matching evidence record has been independently verified. The after-insert trigger attaches that evidence to the new payment ledger row.
- The admin supplier finance invoice cards now support evidence upload, review, private viewing and subsequent payment recording. The external reference and amount must match exactly.
- Added SQL smoke coverage, Deno regression assertions and CI workflow coverage. The release migration-count assertion now expects 138 migrations.

## Operational sequence

1. A finance administrator uploads the receipt or other payment evidence for an approved invoice, specifying the external reference and amount.
2. A different authorised finance administrator verifies or rejects the evidence.
3. Only after verification can the finance administrator record the payment using the same external reference and amount.
4. PostgreSQL independently enforces the match and links the verified evidence to the resulting payment record.

The evidence workflow does not initiate a bank transfer, alter an invoice amount, or mark a payment as verified merely because a file was uploaded. Existing payment recording remains a ledger operation for a payment completed externally.

## Release boundary

This work is committed to the open draft PR #74. It has not been merged, and the migration has not been applied to production. Clean-stack migration and CI results must pass before release.
