# Stage 9.5.168 — Pricing rule maker-checker workflow

## Delivered

- Added a private, authenticated pricing proposal workspace to the existing admin pricing page.
- Pricing makers can submit a new rule with a category, location scope, currency, fixed/per-unit method, base amount, priority and active price components.
- Proposal submissions are stored as pending requests; they do not change active pricing. A unique partial index prevents concurrent duplicate pending rule codes.
- A second authorised administrator can approve or reject a pending request. The database locks the request during the decision and rejects self-approval.
- Approval revalidates the category and every selected component, then creates and activates the pricing rule and its component rows in one database transaction. Rejection records the decision without creating a live rule.
- Physical Surprise proposals must include the complete eight-component card pricing set used by the trusted card price calculator, must use NGN and cannot add a separate base amount that the calculator would ignore.
- Both Edge Function endpoints require the global `manage_pricing` permission, verified JWTs, bounded requests and persistent rate limiting.
- Proposal and decision actions attempt to write persistent audit records. Audit failures are logged server-side and do not expose internal database details to administrators.
- The workflow uses the existing pricing tables and adds only a dedicated maker-checker request table and restricted service-role RPCs.

## Safety boundaries

- No existing pricing rule is edited or overwritten by this workflow.
- Client requests cannot directly insert or activate pricing rows.
- The approval RPC is executable only by the service role; public, anonymous and authenticated database roles are explicitly revoked.
- A maker cannot approve or reject their own proposal.
- Unsupported percentage, formula, tiered and custom pricing methods are not offered in this first workflow.
- Customer price calculation continues to use server-loaded rules and integer minor units.
- No price is seeded or invented, and the new migration has not been applied to the live Rewario Supabase project.

## Files

- `supabase/migrations/075_pricing_rule_maker_checker.sql`
- `supabase/functions/admin-pricing-changes/index.ts`
- `supabase/functions/admin-pricing-decisions/index.ts`
- `admin/pricing/index.html`
- `admin/pricing/pricing.js`
- `admin/pricing/pricing.css`
- `supabase/functions/_shared/pricing-governance.test.ts`

## Verification

The GitHub workflow checks the Edge Function entry points, browser JavaScript, static security contracts and a clean local Supabase migration bootstrap. A successful run is required before this stage is considered verified. The workflow does not deploy the migration or functions to the live project.
