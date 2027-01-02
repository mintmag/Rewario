# Stage 9.5.191 — Supplier finance administration and settlement controls

## Scope

This stage completes the Rewario-side review and payment-allocation controls that follow supplier invoice submission. It does not initiate supplier bank transfers.

## Administrator workspace

The protected Supplier Governance workspace now includes a Supplier Invoices & Settlement panel. It reads the invoice queue, supplier identity, purchase-order reference, invoice dates and amounts, outstanding balance, and previously recorded supplier payments.

An authorised administrator can:

- Approve a submitted invoice.
- Reject an invoice with a reason of at least five characters.
- Record a partial or full payment allocation against an approved invoice.
- Supply the actual external payment reference, payment method and paid date.
- Refresh the queue and view the resulting invoice balance and settlement history.

The workspace does not treat an invoice as proof of payment. Recording a payment only records a payment that Rewario has already confirmed externally; it does not connect to a bank or initiate a transfer.

## Authorisation and database security

- The Edge Function authenticates the Supabase user and requires the existing global `review_suppliers` permission.
- The invoice-review and payment-allocation database functions independently re-check current global permission using the trusted actor ID.
- The check recognises the global Super Admin, a global role permission, or an unexpired global delegated permission.
- The previous unkeyed invoice-review RPC is revoked. The new review signature is callable only by `service_role`.
- The internal permission helper is not executable by client roles or the service role directly.
- Finance tables retain RLS and have no direct authenticated or anonymous table access.
- Review and payment actions are idempotent and create supplier activity events.
- Payment allocations are locked and checked against the invoice's remaining amount to prevent over-allocation.

## Supplier separation

The supplier portal continues to expose only the authenticated supplier's own purchase orders, invoices, payments and allocations. It cannot review invoices, record payments, inspect another supplier's records or access the Rewario admin finance queue.

No supplier, purchase order, invoice, payment, price or inventory data is seeded. Empty queues are expected before genuine suppliers are recruited and real procurement orders exist.

## Verification

- Deno regression test: `tests/customer/supplier-finance-admin.test.ts`
- SQL security smoke test: `tests/sql/20261231_supplier_finance_admin_controls_smoke.sql`
- Full migration bootstrap includes the new security smoke test.
- The admin endpoint is type-checked in Shared Infrastructure CI.

## Remaining follow-on work

Private invoice-document upload, quarantine/inspection and reviewer download access are not included in this stage. They require a separate private storage lifecycle and are not replaced by invoice metadata. The workflow must remain explicit about that boundary until implemented.
