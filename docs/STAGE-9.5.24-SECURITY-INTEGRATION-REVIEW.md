# Rewario Stage 9.5.24 — Shared Infrastructure Security and Integration Review

**Branch:** `fix/stage-9-5-22-shared-compatibility`  
**Review status:** Completed as a repository inspection. No database migration was executed and no production service was changed.

## Executive result

The shared TypeScript modules are type-checked and the existing seven regression tests pass in CI, but the repository is not yet an operational website/app. The current branch contains a substantial architectural skeleton and database design, while the customer/admin frontend entry points and all deployed Edge Function entry points remain empty placeholders.

The next implementation work must connect the architecture end-to-end in controlled stages. Do not deploy or enable real payments until the persistence adapters, database contract alignment, and integration tests are complete.

## Confirmed findings

### 1. Frontend and Edge Function entry points are placeholders — blocking

The following root files currently contain only a newline or are effectively empty: `index.html`, `404.html`, `manifest.json`, `robots.txt`, `service-worker.js`, and `sitemap`. The root `README.md` contains only a heading.

The checked Edge Function entry points are empty: `create-gift/index.ts`, `create-payment/index.ts`, `reveal-gift/index.ts`, and `send-notification/index.ts`. The same placeholder pattern must be verified across all 18 function directories before implementation.

The `docs` and `tests` top-level directories contain only `.gitkeep` at this review point.

**Required action:** implement the responsive PWA shell, customer journeys, admin shell, and Edge Function handlers in the planned architectural order. Do not mistake folder creation for a working feature.

### 2. Persistent rate-limit adapter is absent — blocking before public launch

`_shared/rate-limit.ts` defines a storage contract and correctly rejects missing or invalid stores. It does not provide a production adapter. A persistent implementation must use a database-side atomic operation (for example, a carefully designed Postgres function with concurrency-safe bucket updates), not an Edge Function process-local counter.

The guest-IP helper reads proxy headers. Callers must only use it where the request path and trusted proxy behavior are established; client-controlled forwarding headers must never become a trusted identity.

### 3. Persistent idempotency adapter is absent — blocking financial operations

`_shared/idempotency.ts` defines claim, complete, and fail contracts, but no persistent atomic adapter is present. The adapter must enforce unique claims, request-fingerprint conflicts, ownership-checked completion/failure, safe replay, and bounded expiry under concurrent Edge Function instances.

Payment creation, gift creation/redemption, credit posting, refunds, and other money/value-changing operations must fail closed if the idempotency store is unavailable.

### 4. Audit TypeScript and database enum contracts do not currently align — blocking audit adapter

The TypeScript audit model includes categories such as `ledger`, `gift_redemption`, and `partner`; actor types such as `super_admin` and `supplier`; and actions/outcomes that are not all represented by the constraints in migration 022. Migration 022 uses a different category vocabulary and a narrower actor/outcome vocabulary.

A direct mapping of the TypeScript audit record into migration 022 would therefore reject valid records. Before implementing the audit persistence adapter, reconcile the contract deliberately: either update the migration constraints with a reviewed forward migration or add an explicit, tested mapping layer. Do not edit an already-applied migration in place.

The database migration does establish append-only triggers and restricts direct table writes, which is a useful foundation. The trusted Edge Function must still derive actor identity and role/scope snapshots from verified authentication and authorization—not request-body fields. Request IP must only come from a trusted ingress/proxy source. The caller-supplied event timestamp should be treated as untrusted unless a server policy explicitly permits it.

### 5. Service-role boundary needs enforcement in every Edge Function

`_shared/supabase.ts` correctly documents that the service-role client bypasses RLS and must remain server-side. The function handlers must authenticate the request, load verified identity, check permissions and scope, validate business rules, and only then perform privileged writes. Never expose the service-role key or accept a user ID/role from the request body as proof of identity.

Migrations 023–024 enable RLS and tighten privileges, but RLS being enabled is not proof that every required customer, merchant, partner, staff, and admin access path has correct policies. Full policy tests remain required.

### 6. Webhook helper functions do not verify webhook authenticity

The shared security helpers validate timestamp freshness and signature format; these checks do not establish authenticity. Each provider webhook must verify the exact raw request body against the provider's documented signature algorithm, compare signatures safely, enforce replay protection, and persist event IDs for deduplication before changing financial or order state.

### 7. Media, notifications, voice calls, and AI still need provider/runtime adapters

The shared modules provide validation and policy helpers, not complete delivery integrations:
- Media needs private bucket configuration, upload authorization, content inspection, signed URL issuance, and lifecycle cleanup.
- Notifications need provider adapters, durable delivery records, retry/dead-letter handling, consent/preferences, opt-out, and delivery status reconciliation.
- Voice-call escalation needs explicit consent, quiet-hour rules, attempt limits, cost controls, and opt-out enforcement.
- AI needs a server-side provider adapter, strict schema validation, output moderation/validation, and separation of untrusted user content from system instructions. Gift recommendations must be grounded in approved catalogue inventory and current prices.

### 8. Currency migration prerequisite remains unresolved

Migration 005 provisions NGN-only default credit accounts. The project decision is Nigeria-first, but the shared money and regional architecture is multi-currency capable. Before applying migrations, decide whether initial production is intentionally NGN-only and defer other currencies, or revise the initial migration sequence before the database is first provisioned. Do not create multiple currencies merely because the code has an allowlist.

## Required implementation order from this review

1. Reconcile and document database contracts before writing persistence adapters.
2. Implement persistent rate-limit and idempotency adapters using atomic Postgres operations and tests.
3. Implement the audit persistence adapter after the TypeScript/SQL vocabulary is reconciled.
4. Build and test a single vertical slice end-to-end: authentication/profile → payment intent and verified payment webhook → ledger/credit posting → gift creation → reveal → redemption.
5. Build the remaining customer journeys (Gift Concierge, Gifts, Surprises, media/message studio, marketplace/partners, Gift This, Gift Circles, account/support).
6. Build the admin portal and scoped administrative workflows.
7. Add real provider adapters and sandbox integration tests for payments, notifications, media, and delivery.
8. Run the full migration sequence against a disposable clean Supabase project, verify schema/RLS/triggers/functions, and only then request approval for production migration/deployment.

## Safety and release status

- No migrations were run.
- No production deployment was made.
- No secrets or provider credentials were added.
- The current pull request remains a draft and must not be merged until the review findings are resolved and the complete test suite passes.


## Follow-on correction recorded in Stage 9.5.25

A forward-only migration, `supabase/migrations/028_audit_contract_compatibility.sql`, has been added to align the audit category, actor-type, and outcome constraints with the shared TypeScript audit model while preserving the legacy values from migration 022. It validates all three replacement constraints before commit.

This migration has **not** been executed against Supabase. It must be tested against a disposable database after the full migration sequence has been validated.
