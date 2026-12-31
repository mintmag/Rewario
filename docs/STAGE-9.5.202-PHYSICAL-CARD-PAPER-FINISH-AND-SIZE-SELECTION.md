# Stage 9.5.202 — Physical card paper, finish and size selection

## Customer experience

- The Rewario Surprises sender journey now displays the published, production-ready physical print options returned by the customer-safe catalogue.
- Each option shows its configured name, paper type, paper weight (gsm), print finish/method, size tier and actual dimensions.
- The customer can compare signature and premium options, including Standard, Large, Giant and Mega-Giant sizes when those options are genuinely configured and available.
- The sender still sees the card front, inside and back preview. The chosen print option is submitted with the unpaid order draft.
- The page does not invent paper stocks, dimensions, finishes or prices. If no production-ready print option is available, order submission remains disabled.

## Server-side validation and snapshot

- The order request accepts an optional UUID print-option selection.
- Before creating a draft, the server rechecks that the selected option is Nigerian NGN stock, customer-selectable, active, not temporarily paused, within its availability dates, and linked to an active production-ready specification.
- The trusted option identity and production specification are copied into the existing `card_personalisation_snapshot` JSONB field. No new migration is required.
- Supplier identities, internal procurement costs and private operational metadata are not included in the customer snapshot.
- A stale or paused selection is rejected; the sender must refresh and choose an available option.

## Option-specific pricing

- Each print option has its own approved price rule, using the existing pricing governance schema and maker-checker workflow.
- Rule code convention: `SURPRISE_PRINT_<OPTION_CODE>`, where `<OPTION_CODE>` is the exact print catalogue option code in uppercase.
- The pricing administration page documents this convention.
- Quote calculation revalidates that the chosen print option is still active and available, then selects only the matching approved option-specific rule and the applicable location scope.
- The quote requires all eight trusted NGN price components. Missing or unapproved option pricing fails closed; it never silently falls back to a generic price.
- Administrators can use the existing independent pricing proposal/checker workflow to configure different prices for simple, premium, textured or larger card options.

## Verification

- Extended surprise-order parser regression tests for print-option UUID validation.
- Extended customer page regression tests for print material/finish/size selection, server validation, order snapshotting and option-specific pricing.
- Existing Edge Function type-check and shared infrastructure CI cover the modified functions.
- No database migration was added. The existing schema and pricing maker-checker workflow are reused.

## Release boundary

The customer UI and API code are on the development branch. This stage does not seed fictional print stock, publish unverified options, approve prices, activate printing, collect payment, migrate hosted Supabase, merge PR #15 or deploy production. Actual choices and prices appear only after Rewario administrators configure and independently approve the relevant catalogue and pricing records.
