# Stage 9.5.242 — Rewards fulfilment lifecycle and recovery

## Implemented
- Migration 108 adds a provider-neutral, one-job-per-redemption fulfilment outbox.
- Staff approval creates the job only after points and stock have already been atomically reserved.
- Workers claim jobs with bounded batches, `FOR UPDATE SKIP LOCKED`, five-minute leases and per-claim fencing tokens.
- Retries use bounded exponential backoff and a maximum of eight attempts.
- A confirmed fulfilment requires a provider reference and atomically consumes the stock reservation, marks the redemption fulfilled and appends an audit event.
- Failed or ambiguous provider outcomes are quarantined for manual review. They are never automatically refunded because a timeout can hide a successful provider-side fulfilment.
- Staff can retry a reviewed job or cancel it through the existing atomic cancellation RPC, which reverses points and restores finite stock once.
- All RPCs are SECURITY DEFINER with an empty search_path and service_role-only execution. Job rows are RLS-protected; audit events remain append-only.

## Release boundary
No customer redemption API or UI is enabled. No provider adapter is activated, no provider credential is configured, and no dispatch worker is deployed. The service-role RPC boundary is the backend contract; a separately authenticated staff/worker Edge Function and provider reconciliation adapter remain required before customer redemption can be enabled. Staff actor identity must be verified by that future Edge Function before calling approval/review RPCs.

No hosted database migration or production deployment was performed.
