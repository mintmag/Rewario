# Stage 9.5.165 — Corporate gifting customer workspace

## Customer experience
- Added a private corporate gifting workspace to the customer area.
- Signed-in users can see corporate accounts they own or are active members of.
- The workspace displays the business account's legal/trading name, reference, status, verification state and the current member role.
- It displays active brand profiles and existing campaign history.
- Eligible owners, business administrators and campaign managers on active, verified accounts can create a campaign draft.
- Campaign draft fields include name, purpose, gifting service, optional approved brand profile, optional schedule and planned recipient count.
- The customer is told clearly that a draft has not been approved, funded or sent.

## Security and restrictions
- The browser reads account, membership, brand and campaign records through the authenticated Supabase client and existing RLS.
- The campaign write is sent to the authenticated `corporate-campaigns` Edge Function, which independently verifies account status, role, brand ownership/approval, field allow-list, schedule and recipient bounds.
- The endpoint is idempotent, rate-limited and audited.
- Campaign creation never reserves money or sends a gift. Bulk recipient upload, budgets, maker-checker approval, funding and dispatch remain separate workflows.
- Corporate users do not receive platform administrator permissions.

## Validation
- Route tests verify private indexing, the isolated corporate page entry point and draft-only messaging.
- Shared infrastructure CI type-checks the campaign endpoint and runs service contract tests.
- No production deployment or data migration was performed.
