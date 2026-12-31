# Stage 9.5.88 — Customer-Safe Physical Card Catalogue API

## Objective
Implement the first customer-facing backend layer for Rewario's physical card collection using the existing design, print-specification, print-option and packaging tables. Do not create duplicate catalogues or expose internal production costs.

## Implemented
- Migration 057 adds an explicit size tier to existing physical print specifications: standard, large, giant and mega_giant.
- Migration 057 adds an explicit customer-publication gate to print options. It defaults to false, so existing options are not automatically exposed to customers.
- Migration 057 removes direct anon/authenticated SELECT access to print specifications, print options and packaging options. Customers must use the narrow catalogue API instead of reading internal cost fields.
- Added GET Edge Function list-physical-card-catalogue.
- The endpoint returns published gift designs explicitly supporting the existing physical_surprise context, with safe category and preview metadata.
- It returns only active, currently available NG/NGN print options whose customer-selectable flag is explicitly enabled and whose linked print specification is active.
- Size responses include the configured physical dimensions in millimetres, tier, orientation, stock, weight, print sides, finish, fold, bleed/safe margin and personalisation capabilities.
- It returns a restricted set of compatible active card-only packaging metadata.
- It does not return print base price, setup fee, additional-copy cost, packaging price, internal metadata, supplier information, production notes or customer/order data.
- Final retail pricing is explicitly marked quote_required. No amount is guessed or presented as a final checkout price.
- Public endpoint uses persistent IP-based rate limiting, standard Edge Function security headers and no-store responses.
- Added the function configuration with JWT verification disabled because catalogue browsing is public; the endpoint still uses server-side service-role access and a persistent rate limit.

## Product and operational improvements preserved
- Same Rewario brand identity across physical and digital gift-card experiences.
- Design, physical size/print option, envelope and packaging are distinct choices.
- Mega-Giant is not selectable until an administrator has configured a real specification and explicitly published an eligible print option.
- No design or size is automatically enabled by the migration.
- No supplier or print-provider identities are customer-visible.
- The preview is a design reference; final proof generation and customer approval remain a later production workflow.

## Verification
- Added a SQL smoke test for size-tier constraints, default-disabled publication, revoked direct customer table access and continued RLS.
- Full clean migration bootstrap must pass with 57 migrations.
- Edge Function type-check and repository CI must pass before merge.

## Not activated
- No card artwork is seeded or published because actual print-ready designs still need to be created.
- No dimensions, commercial prices or production capacity are invented.
- No customer order draft or payment is created by this endpoint.
- No production Supabase migration or Edge Function deployment is claimed.
- Both customer services remain under their existing disabled-by-default launch controls.
