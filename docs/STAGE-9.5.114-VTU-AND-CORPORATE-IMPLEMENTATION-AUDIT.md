# Stage 9.5.114 — VTU and corporate capability implementation audit

## Scope

This is a repository-state audit, not a statement that airtime/data or corporate gifting are already operational.

## Findings on the current feature branch

- The product architecture now explicitly preserves airtime, mobile data and other approved bill/value services as core Rewario product lines.
- Gift redemption options already include airtime and data as value-redemption categories.
- The current Supabase Edge Function directory does not contain a standalone airtime top-up, data bundle purchase, bill-payment, provider callback/reconciliation or VTU transaction function.
- The customer page tree does not yet contain a complete standalone airtime/data/bill purchase journey.
- `js/services/corporate.service.js` exists only as an empty placeholder; there is no completed corporate organisation service or corporate card studio in the current branch.
- The customer tree does not yet contain a corporate gifting workspace or bulk campaign journey.
- The master architecture register now defines the complete intended scope and security/operational requirements for both areas.

## Consequence

Airtime/data and corporate gifting are preserved requirements, but their complete implementation remains outstanding. No UI placeholder or gift-redemption option is represented as a completed VTU business line. No corporate logo field is represented as a complete corporate gifting system.

## Recommended implementation order

1. Finish the digital envelope catalogue schema, sender selection, immutable gift snapshots and recipient opening journey.
2. Audit the existing payment/provider abstractions and migrations before designing standalone VTU transaction tables or provider routes.
3. Implement standalone airtime/data journeys and a provider-neutral fulfilment state machine, including idempotency, uncertain-outcome reconciliation, callback verification, reversal and support.
4. Add approved bill categories only when provider catalogue, commercial configuration and reconciliation are verified.
5. Implement corporate organisation tenancy, roles, logo/brand asset controls and corporate card template design.
6. Add bulk recipient import, preview, maker-checker approval, budget/cost-centre controls, per-recipient delivery tracking and privacy-safe reporting.
7. Add dedicated integration, security, concurrency and operational tests before any provider or production activation.

## Release boundary

No VTU provider was selected or activated, no provider credentials were configured, no payment route was changed, no corporate organisation schema was applied, and no production database or deployment was modified. Provider choice and live integration require verified commercial/API terms and controlled configuration.
