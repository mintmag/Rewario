# Stage 9.5.159 — Corporate campaign draft workflow

## Customer capability
- Verified corporate account owners, business administrators and campaign managers can create a campaign draft.
- Campaign drafts support campaign name, campaign purpose, gifting service, optional approved brand profile, schedule and planned recipient count.
- Drafts begin in `draft` status and are not approved, funded, budget-reserved or sent.
- Bulk recipient import, payment, budget reservation, maker-checker approval and dispatch remain separate controlled stages.

## Server-side controls
- Supabase Auth access token is verified on every request.
- Account must be active and verified.
- Role is derived from the account owner record or an active corporate membership; the request cannot supply its own role.
- Only owner, business_admin and campaign_manager roles may create drafts.
- Optional brand profile must be active, approved and belong to the same corporate account.
- Input keys, campaign type, gifting service, dates and recipient count are validated server-side.
- Persistent rate limiting and idempotency prevent repeated submissions from creating duplicate campaigns.
- Successful draft creation is written to the central audit log.
- The campaign is always inserted with `campaign_status = draft`.

## Deliberate restrictions
- No client-supplied budget or financial amount is accepted.
- This endpoint does not approve, fund, reserve budget, import recipients, send gifts or trigger notifications.
- It does not grant corporate users Rewario administrator privileges.
- Live provider integrations are not involved.

## Validation
- Deno type-check is included in the shared infrastructure workflow.
- Static regression checks cover authentication configuration, role allow-list, verified-account requirement and draft-only state.
- No production deployment or migration was performed.
