# Stage 9.5.196 — supplier-facing reviewer-note privacy

## Change

The supplier finance read endpoint now returns invoice and supporting-document reviewer notes only when the corresponding record is rejected. Notes associated with submitted, under-review, verified, approved or other non-rejected states are returned as null.

## Reason

Reviewer notes may contain internal operational context. Suppliers need actionable rejection feedback, but do not need unrestricted access to internal notes throughout the invoice lifecycle.

## Verification

A Deno regression test checks both invoice and supporting-document response mappings. The full migration bootstrap, database/storage tests, shared infrastructure tests, notification tests and SEO checks must pass on this stage's head commit before this change is treated as verified.

## Scope

Read-response privacy only. No invoice status, evidence status, payment, allocation or production data is changed.
