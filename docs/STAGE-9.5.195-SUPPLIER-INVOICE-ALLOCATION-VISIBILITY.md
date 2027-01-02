# Stage 9.5.195 — supplier invoice settlement allocation visibility

## Purpose

Give supplier users a clear, invoice-level view of how recorded Rewario settlement payments have been allocated against their submitted invoices. Aggregate paid and outstanding totals alone do not provide enough reconciliation detail.

## Implementation

- The authenticated supplier finance endpoint now returns payment-allocation rows already scoped to the supplier's invoice IDs.
- The supplier portal maps each allocation to the corresponding supplier-visible payment record.
- Each invoice displays the allocated amount, payment reference and recorded paid date.
- If an allocation has no matching payment record in the returned supplier response, the portal shows a neutral unavailable-reference message rather than inventing a reference.
- Existing membership, supplier activation, verification, signed-agreement and tenant-scoped invoice checks remain in force.
- The finance ledger remains authoritative; this is a read-only presentation enhancement and does not create or alter payment records.

## Verification

Added a Deno regression test asserting that the supplier endpoint returns allocations and the portal renders invoice-level allocation details. The change must pass the full supplier-finance Deno suite and clean Supabase bootstrap checks before it is considered verified.

## Boundaries

This stage does not expose private bank receipts or internal reviewer notes to suppliers. It does not initiate payments, alter allocations, or modify production data.
