# Stage 9.5.278 — Customer Intelligence Gateway and First Domain Integrations

## Purpose

Connect the deterministic task router to existing customer-facing Rewario services without creating a parallel data-access or transaction layer.

## New endpoint

`POST /functions/v1/rewario-intelligence-customer`

- Requires a verified Supabase Auth user JWT.
- Resolves the customer actor from verified `app_metadata`; browser-supplied roles are not accepted.
- Accepts only `request_text`, bounded to 500 characters.
- Applies a persistent per-user rate limit.
- Routes through the shared task registry and deterministic router.
- Delegates to existing Rewario Edge Functions with the same verified user JWT and project publishable/anon key.
- Does not query business tables itself, bypass RLS for domain data, mutate transactions, create gifts, or approve actions.
- Uses a bounded upstream timeout and safe service-unavailable response.

## Connected customer tasks

| Task | Existing service | Behaviour |
|---|---|---|
| `gift_guidance` | `rewario-concierge` | Calls the existing catalogue-aware digital gift Concierge. |
| `surprise_guidance` | `rewario-concierge` | Calls the existing physical Surprises Concierge. |
| `gift_status_explanation` | `list-sent-gifts` | Retrieves only the authenticated sender's latest five sent gifts and returns a minimised status projection. |
| `service_status_explanation` | `vtu-history` | Retrieves only the authenticated customer's first page of value-service history and returns a minimised projection of the latest five. |

Gift status labels are explanatory only; the underlying status comes from the existing gift history endpoint. The response omits recipient names, private PINs, internal identifiers, payment credentials and unrelated fields. VTU recipient values are already masked by the owning service and remain masked.

## Not yet connected

Message Studio, Card Studio, support case retrieval, received-gift/recipient account-free journeys, redemption, wallet/rewards, delivery, merchant/supplier and admin workflows are not silently treated as connected by this endpoint. They remain future domain adapters. Unconnected recognised tasks return an explicit `not_connected` integration state.

## Security and operational boundaries

- The gateway verifies the caller before parsing or routing.
- It derives actor role from server-verified Auth metadata.
- It forwards only the caller's bearer token to existing customer APIs; the service-role key is never forwarded.
- Existing domain APIs re-verify the JWT, enforce ownership and apply their own rate limits.
- The gateway accepts no user ID, gift ID, transaction ID, role, scope, action or provider parameter from the request.
- Unknown, ambiguous, unverified and high-risk requests do not trigger domain calls.
- No payment, credit, redemption, fulfilment or administrative write is executed.
- No migration or provider secret is required.

## Tests and release

- Added pure result-shaping tests for gift history, VTU history and Concierge response validation.
- Existing domain endpoint tests remain authoritative for data ownership and status.
- Function configuration keeps JWT verification enabled.
- No production deployment or feature activation is included in this stage.
