# Stage 9.5.274 — Communication Delivery Enforcement

## Purpose
Apply the unified customer consent ledger at the actual optional communication send boundary, without allowing support or marketing preferences to suppress essential service notices.

## Implemented
- Added a shared server-side consent evaluator scoped to channel, provider, provider account, external contact and purpose.
- Human-approved Resend email support replies and Meta WhatsApp support-template replies now use that evaluator before approval persistence or provider submission.
- Support replies remain available in customer-initiated threads unless that exact contact/channel/provider has opted out of support.
- Marketing delivery is deny-by-default: only an explicit `opted_in` record permits it. Missing, opted-out, invalid or unreadable consent does not authorize marketing.
- Preference lookup errors fail closed for support and marketing.
- Essential transactional notices are explicitly outside this optional preference evaluator. Gift receipts, delivery updates, payment/security notices and OTP flows are not blocked by support or marketing preferences.
- Added shared evaluator tests for opt-out scope, absent/explicit marketing consent, database failures, unknown states and essential-notice separation, plus architecture regressions.

## Scope and activation boundaries
- No marketing send pipeline currently exists; this stage establishes the required reusable server-side gate for any future marketing sender.
- SMS preferences and SMS sending suppression remain unavailable until the SMS contact identity and inbound opt-out workflow are implemented.
- No production migration, production Edge Function deployment, provider secret change, live provider activation, outbound message, PR merge or production deployment was performed.
