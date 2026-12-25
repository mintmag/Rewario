# Stage 9.5.166 — Trusted physical card price preview

## Customer capability
- After saving an unpaid card-only order draft, the customer can request a price preview.
- The preview shows the total and customer-visible price components, with a short validity window.
- The preview is available only for the authenticated sender's own unpaid card-only draft.
- The customer is told that payment is not available yet and Rewario will confirm the order and payment arrangements before production.

## Server-side pricing
- The endpoint accepts only the order UUID; it never accepts a price, fee, discount, tax or total from the browser.
- It verifies ownership, card-only order type, draft status, unpaid status and NGN currency.
- It selects the active physical-surprise pricing category and the best valid rule for the delivery location (city, then state, then country; priority breaks ties).
- A rule is quoteable only when it contains exactly one active component for each required code: `card`, `printing`, `packaging`, `delivery`, `service`, `other`, `tax`, `discount`.
- The component calculation methods must be fixed or per-unit. Unsupported or incomplete rules fail closed.
- Calculation uses integer minor units and the existing deterministic `calculateSurpriseCardPrice` engine.
- Only customer-visible line labels and amounts are returned. Internal pricing rule IDs, codes and hidden components are not exposed.
- Persistent rate limiting is applied.

## Current boundary
- This endpoint returns a preview only. It does not persist a `price_quotes` record, accept the price, create a payment session or mark the order paid.
- No default price values are invented. If no active location-appropriate rule exists, the customer receives a friendly unavailable message.
- Quote persistence, approval and payment hand-off remain separate work before production charging is enabled.
