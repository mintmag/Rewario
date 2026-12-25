# Stage 9.5.123 — Admin Merchant Governance Register

## Delivered
- Added an authenticated, read-only merchant governance Edge Function. It verifies the user JWT, checks the existing global `manage_marketplace` permission server-side, applies persistent per-user/IP rate limiting, and returns a no-store response.
- Added a restricted admin workspace for merchant search and verification-status filtering. It displays legal/public merchant names, internal merchant reference, verification/agreement/account state, and aggregate store/listing progress.
- Store and listing summaries are bounded to the current merchant page; no supplier tables, supplier identities, procurement costs, private SKU values or customer records are queried.
- Browser code uses the authenticated user's access token only. It does not access service-role credentials or write privileged data.
- The workspace explicitly advertises onboarding, verification, agreement, store and listing mutations as disabled until their audited transaction boundaries are implemented.

## Security and limitations
- No merchant onboarding or verification action is enabled; a read-only display is not approval.
- No new merchant, store, listing, agreement or supplier data is seeded or fabricated.
- The endpoint uses the existing global `manage_marketplace` permission; regional delegation is not yet implemented for merchant records.
- Summary queries are capped (500 stores and 2,000 listings per page) to bound workload. Large merchant catalogues will need server-side aggregate views before operational scale.
- No production database migration, production deployment, supplier activation or provider integration was performed.

## Verification
- Added the endpoint to Supabase function configuration and the shared Deno type-check workflow.
- Browser module syntax is covered by the existing admin JavaScript syntax check.
