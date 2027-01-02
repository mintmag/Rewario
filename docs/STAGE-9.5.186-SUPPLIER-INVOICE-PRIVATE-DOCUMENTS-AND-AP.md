# Stage 9.5.186 — Private supplier invoice documents and accounts-payable controls

## Implemented on the feature branch

- A dedicated private Storage bucket accepts PDF invoices only, with a 10 MB object limit. No direct browser Storage policies are created.
- Invoice metadata and upload-session tables have RLS enabled and no browser-facing table privileges. The service role has read-only table access; mutations are performed through narrowly scoped SECURITY DEFINER RPCs with an empty search path.
- Active supplier owners and managers can submit invoices from their tenant-scoped supplier portal; supplier membership, supplier activation, verification, agreement and purchase-order ownership are checked server-side. Staff can also register an invoice on a supplier's behalf through the admin Edge Function. All upload actions are rate-limited.
- Finance managers and Super Admins receive the separate upload, review and approval permissions. Maker-checker enforcement still requires different people for upload, verification and approval. Supplier uploads create supplier activity events without incorrectly attributing the supplier actor as a Rewario administrator.
- Uploads are streamed with a hard byte limit, checked for the PDF signature, SHA-256 hashed, and stored under server-generated supplier-scoped object paths. Upload sessions are idempotent; retries verify an existing object's hash rather than overwrite it.
- Invoice records are linked to a supplier and that supplier's submitted procurement order. Currency must match the order, the order must have a positive approved total, and cumulative non-rejected invoices plus pending submissions cannot exceed that total. Invoice numbers are unique per supplier while active; a rejected invoice can be corrected and resubmitted without deleting its rejected history.
- Reviewers cannot review an invoice they uploaded. A reviewer records either verified or rejected with a timestamp and private note.
- Approval is a separate permission and atomic action. Only verified invoices can be approved, and the approver must differ from both the uploader and verifier.
- Private download links are signed for 60 seconds. The admin supplier workspace includes invoice upload, private document access, review and approval controls.
- Upload, verification, rejection and approval each create immutable supplier activity events.

## Explicit boundaries

- Invoice approval is not a payment instruction. No payment gateway, bank transfer, disbursement or supplier payout is triggered.
- Verification is an administrative document check, not a claim of automated tax, legal or accounting validation. PDF signature and hash checks do not constitute malware scanning; a malware-scanning/quarantine integration remains a required hardening step before broad supplier rollout.
- No production Supabase migration or Edge Function deployment was performed. Migration 20270102030000_supplier_invoice_private_documents_and_approval.sql must be reviewed and explicitly approved before production application.
- Expired or incomplete invoice upload sessions and orphaned private objects require a separately bounded cleanup worker; this stage deliberately does not delete stored files after an ambiguous completion error.

## Verification

- Added tests/sql/080_supplier_invoice_private_documents_smoke.sql covering private bucket and grants, RLS, RPC execution boundaries, upload registration, uploader/reviewer separation, verifier/approver separation and activity events.
- The SQL smoke test has been added but has not yet been executed against a disposable database.
- End-to-end browser upload and review tests remain to be run after the Edge Function and migration are available in a test Supabase environment.