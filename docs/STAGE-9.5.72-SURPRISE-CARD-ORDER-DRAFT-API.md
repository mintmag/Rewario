# Stage 9.5.72 — Rewario Surprises card-only order draft API

## Implemented

- Added `supabase/functions/create-surprise-order/index.ts`.
- Requires a verified authenticated Rewario user and a valid `Idempotency-Key` header.
- Reuses the Stage 9.5.71 allow-listed card-only request parser.
- Enforces a persistent per-user limit of five creation attempts per five-minute window.
- Claims idempotency through the existing PostgreSQL-backed idempotency store. A deterministic order reference and stored idempotency hash allow safe recovery after an uncertain insert outcome.
- Inserts into the existing `public.surprise_orders` table, with sender identity sourced only from verified authentication.
- Stores delivery details, explicit recipient-call consent, privacy preferences and card personalisation. The existing database trigger records the initial order event.
- Records an audit event and persists a replay-safe public response.
- Added the endpoint to shared CI type-checking and configured JWT verification explicitly.

## Deliberate limits

The endpoint creates an unpaid `draft` only. It does not calculate card, printing, packaging, service or delivery fees. The pricing snapshot is marked `not_yet_calculated`, and the response directs the next step to pricing. It does not create a payment transaction, activate a payment provider, print or package a card, schedule a courier, or contact the recipient. No voice call is placed. A recipient call preference is stored only when explicit authorisation is supplied.

Product-only and product-plus-card orders remain unavailable. No schema migration was added or applied. No live Supabase data, secrets, provider settings, webhooks, scheduled jobs or production deployment were changed.

## Validation

The workflow type-checks the new Edge Function entry point and runs the existing shared regression suite, including the Stage 9.5.71 parser tests. Completion status must be read from the GitHub Actions run for the resulting commit; a committed workflow is not itself evidence of a passing run.
