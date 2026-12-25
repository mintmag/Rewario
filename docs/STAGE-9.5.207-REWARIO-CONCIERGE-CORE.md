# Stage 9.5.207 — Rewario Concierge Core

## Scope

Adds the first internal, rules-based Concierge experience to the Digital Gifts and Physical Surprises journeys. It is deterministic application logic, not a trained language model, and requires no external AI provider credentials.

## Digital Gift Concierge

- Reinforces the Rewario Gifts model: sender chooses Rewario Credit value; recipient chooses how to redeem.
- Does not select airtime, data, merchant vouchers or products on the recipient's behalf.
- Can use the sender's entered budget, occasion, relationship and priority as advisory context.
- Keeps message and envelope personalisation optional.
- Does not create a gift, activate value, send notifications, redeem credit or process payment.

## Physical Surprises Concierge

- Reads counts from the actual published marketplace, published physical card catalogue, production-ready customer-selectable print options and active customer-selectable packaging options.
- Uses the same publication, activation, country and availability constraints as the customer-facing catalogues.
- Never exposes supplier identities, procurement information or internal costs.
- Does not invent products, stock, prices, delivery coverage or quotes.
- Advises that delivery and complete price must be confirmed by the existing quotation and fulfilment process.

## Security

- Authenticates through Supabase Auth; user identity comes from the verified access token.
- Applies persistent per-user rate limiting.
- Validates a strict allow-list of request fields and bounded lengths.
- Reads catalogue data through a server-side service-role client and returns only aggregate counts and advisory text.
- Does not write user preferences or Concierge results to the database.
- Does not call an external AI provider or initiate a transaction.

## Browser integration

- Digital mode is embedded in `customer/gifts/create.html`.
- Physical mode is embedded in `customer/surprises/index.html`.
- Both use `js/concierge.js` and `js/services/concierge.service.js`.
- Results are rendered with DOM text nodes, not HTML injection.
- The user remains in control of all selections and submissions.

## Release

The Edge Function `rewario-concierge` is included in the production customer-gift Edge Function release workflow. It must be deployed with JWT verification enabled.
