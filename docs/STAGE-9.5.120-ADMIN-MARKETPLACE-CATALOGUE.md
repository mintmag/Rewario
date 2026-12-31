# Stage 9.5.120 — Admin Marketplace Catalogue Workspace

## Delivered
- Added authenticated `admin-marketplace-catalogue` Edge Function.
- Every request verifies the caller's JWT and requires the existing `manage_marketplace` permission at global catalogue scope.
- Uses persistent per-user/IP rate limiting.
- Returns a paginated read-only product register with category, product type, publication status and timestamps.
- Does not return supplier identities, supplier offers, wholesale/procurement prices, internal supplier SKUs or customer data.
- Added `/admin/marketplace/` with status filtering, pagination, secure session handling and a read-only catalogue table.
- Replaced the Admin home page's Marketplace placeholder navigation item with a link to the new workspace.
- Registered the endpoint with JWT verification and added it to CI Edge Function type-check coverage.

## Deliberate boundaries
- This is a read-only first workspace. Product create/edit, approve/reject/publish, supplier management, offers, inventory, media upload and audit-backed mutations are not enabled yet.
- No browser-side database writes or privileged credentials.
- No production Supabase deployment, migration or Vercel deployment was performed.
