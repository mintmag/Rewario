# Stage 9.5.193 — Supplier finance reconciliation and reporting

## Delivered implementation

- Adds a PostgreSQL report function that aggregates the full invoice, payment and allocation ledger. Totals are not calculated from the admin queue's limited display window.
- Groups totals by currency and reports submitted, under-review, rejected, approved and paid invoice counts; invoiced amount; approved payable; allocations against invoices; outstanding and overdue payable; recorded payments; payment allocations; and unallocated payment amount.
- Detects payment/allocation amount mismatches, supplier or currency mismatches, invoice over-allocation, invoice status/balance inconsistencies, and allocations made against submitted, under-review or rejected invoices.
- Enforces global `review_suppliers` permission inside PostgreSQL. The report RPC is executable only by `service_role`; the Edge Function authenticates the requesting staff user before invoking it.
- Adds a finance reporting panel in the supplier administration workspace. The exception list is capped at 500 records and explicitly flags when the cap is reached.

## Important boundaries

This stage reports ledger consistency; it does not modify or auto-correct financial records. It does not connect to a bank, verify a bank statement, initiate a supplier transfer, or claim an external payment is settled without an actual payment reference. Those remain separate operational/provider integrations.

## Verification

- Deno regression: `tests/customer/supplier-finance-admin.test.ts`
- SQL security and coverage smoke: `tests/sql/20261231_supplier_finance_reconciliation_reporting_smoke.sql`
- Clean local Supabase migration bootstrap includes the new migration and smoke test.
- Production migration/deployment has not been performed. CI must pass before this stage is considered verified.
