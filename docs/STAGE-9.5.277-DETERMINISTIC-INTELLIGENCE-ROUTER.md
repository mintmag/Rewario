# Stage 9.5.277 — Deterministic Rewario Intelligence Task Router

## Purpose

Implement the first executable runtime component after the full-platform audit. The router converts bounded natural-language requests into existing registered Rewario task policies. It does not fetch records, call providers, create transactions or mutate business state.

## Implementation

- Added `supabase/functions/_shared/intelligence-router.ts`.
- Reuses the existing `authorizeIntelligenceTask` and `REWARIO_INTELLIGENCE_TASKS` registry; no duplicate policy list is created.
- Uses bounded Unicode-normalised text matching against an explicit allow-list of task patterns.
- Routes supported customer, support-staff, merchant, supplier and admin requests only when the caller supplies server-verified identity and scope.
- Returns a typed decision: routed, clarification required, denied or unsupported.
- Declares required record/assignment context for status and staff tasks; the router does not pretend those records have already been loaded.
- Blocks explicit financial, fulfilment, privilege and security-alert mutation requests before task selection.
- Ambiguous requests require clarification; unknown requests fail closed.
- The actor type and verification flags are trusted server-side inputs only. An HTTP endpoint must derive them from verified authentication, live permission and scope checks; it must never accept them from the browser.

## Tests

Added `intelligence-router.test.ts` for:
- Digital Gifts and physical Surprises separation.
- Gift and value-service status routing.
- Message Studio and Card Studio routing.
- Customer support, assigned support tasks, merchant and supplier routing.
- Admin operations, SLA and security triage routing.
- Ambiguity, unsupported input and size limits.
- Unverified identity/scope denial.
- Blocking financial, fulfilment, privilege and security mutation requests.

## Boundaries

- This is a deterministic routing foundation, not a generative language model or a complete agent.
- It does not call a domain API or expose customer data.
- It does not activate automation schedules or background workers.
- It does not add migrations, provider secrets, provider activation or production deployment.
- Later domain adapters must call existing authenticated APIs and preserve all current domain invariants.

## Next integration

Connect the router to a server-side customer Intelligence endpoint. The endpoint must derive verified actor context, route the request, then call only the exact existing domain service allowed for the routed task. The first connected read-only capability should explain the authenticated customer's own gift lifecycle and value-service transaction status.
