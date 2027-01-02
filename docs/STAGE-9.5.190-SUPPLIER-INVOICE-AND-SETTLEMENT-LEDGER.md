# Stage 9.5.190 — Supplier invoice and settlement ledger foundation

## Purpose
Suppliers need a private view of Rewario purchase orders, submitted invoices and settlement records. Supplier invoice submission is separate from sender gift checkout: a customer's payment for a Surprise is not proof that Rewario has settled its supplier payable.

## Implemented in this stage
- Tenant-scoped supplier invoice submission against an eligible Rewario purchase order.
- Invoice number uniqueness per supplier, date/due-date checks, matching order currency and amount ceiling.
- Idempotent invoice submission with immutable supplier activity events.
- Private invoice, payment and allocation tables with no direct client table access.
- Rewario-only invoice review RPC with approve/reject decisions and required rejection notes.
- Rewario-only payment-recording RPC supporting partial and full allocations, external payment references, method, paid date and recorded-by identity.
- Atomic outstanding-balance checks prevent allocations beyond the invoice balance.
- Supplier portal invoice submission and read-only invoice/payment history, restricted to the supplier tenant.

## Release boundary
The payment-recording RPC records a payment only when Rewario finance explicitly supplies the actual external payment reference and paid date. It does not initiate a bank transfer or infer payment from gift checkout. A finance-authorised admin interface and private invoice-document upload/review remain follow-on work; this stage must not be represented as a complete accounts-payable user journey until those controls are delivered and tested.

No supplier, invoice, payment or catalogue records are fabricated. No production migration or deployment is performed.
