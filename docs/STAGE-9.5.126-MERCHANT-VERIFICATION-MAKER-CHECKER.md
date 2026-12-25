# Stage 9.5.126 — Maker-Checker Merchant Verification Decisions

## Delivered

- Added migration 064 and a private decision-proposal table with idempotency, one-pending-proposal-per-case enforcement and RLS.
- Added separate permissions: propose marketplace verification decisions and approve marketplace verification decisions.
- Marketplace Managers can propose decisions by default. Super Admin has both permissions; independent checker permission is not assigned to other roles by default and can be delegated explicitly.
- Added service-role-only SECURITY DEFINER RPCs with empty search_path for proposal creation and checker review.
- Proposal creation requires a due-diligence summary, a reason code, a case in an eligible review state and no unreviewed submitted evidence. Verification approval additionally requires at least one accepted evidence item.
- A different authorised checker must approve or return the proposal. The case opener and proposal maker cannot approve it.
- Checker approval atomically updates the proposal, verification case and merchant verification status and records an immutable audit event.
- Returning a proposal leaves the merchant and case verification state unchanged and allows the maker to submit a corrected proposal with a new idempotency key.
- The merchant can become verified or rejected, but merchant_status remains pending and agreement_status remains not_signed. Agreement execution, store activation and product publishing are separate future gates.
- Added the authenticated admin verification decision Edge Function and a maker-checker section in the merchant governance workspace.
- Delegated checkers can read the merchant register, evidence and decision proposals without receiving broad marketplace write access. Evidence uploads and evidence review remain restricted to manage_marketplace.
- Added a SQL smoke test for permission assignments, RLS, service-role read-only access, RPC boundaries, idempotent proposals, self-approval rejection, return/re-proposal, final audit events and activation separation.

## Not delivered

- Agreement generation, signature verification and agreement lifecycle.
- Merchant activation, store activation or listing publication.
- Automated legal, sanctions, fraud or business-registry checks.
- A dedicated permission-delegation user interface; the existing administrative permission delegation mechanism remains the route for assigning checker authority.

## Verification

The full clean Supabase bootstrap and Stage 9.5.126 SQL smoke test passed in CI run 50661966136. All 64 migrations applied successfully; the maker-checker SQL smoke test passed, and shared Deno/type checks, browser JavaScript syntax, CORS regression tests, database/storage tests, recipient notification controls and SEO safeguards passed. No production database or deployment was changed.