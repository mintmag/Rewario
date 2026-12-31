# Stage 9.5.169 — Immutable pricing-rule version history

## Scope
- Every approved new pricing rule now creates version 1 in the same database transaction as rule creation and component insertion.
- The stored snapshot contains the complete approved rule row and ordered rule-component/component records.
- The record identifies the maker, independent approver, and originating change request.
- Unique constraints prevent duplicate versions and duplicate snapshots for one request.
- UPDATE, DELETE and TRUNCATE are blocked by database triggers. API client roles have no direct table privileges; the service role reads and inserts.
- Existing quote snapshots are not rewritten. Quote history remains the record of the price actually presented at quote time.

## Current limitation
This stage records the initial approved version only. Existing-rule edit/deactivation proposals and subsequent version numbers will be introduced in a later maker-checker stage. No live database was migrated and no production pricing was changed.
