# Rewario Placeholder Inventory — 19 December 2026

## Purpose

This is a measurable inventory of files that were one byte in the development branch tree at the time of this audit. It is not a claim that every listed module is the complete list of unfinished work: larger files can still contain TODOs, stubs, incomplete flows, or unimplemented business rules and require separate review.

## Audit snapshot

- Branch: `fix/stage-9-5-22-shared-compatibility`
- Snapshot commit: `ab201721a0095170952f61131aeeb664b71cf18c`
- Tracked files in Git tree: 352
- Files with a recorded size of one byte or less: 84
- Intentional directory markers (`.gitkeep`): 48
- Non-marker one-byte files requiring implementation or disposition: 36

The 36 non-marker files are listed below. They must not be treated as production-ready simply because their paths exist.

## Customer-facing stylesheets

- `css/admin.css`
- `css/cards.css`
- `css/forms.css`
- `css/marketplace.css`
- `css/media-studio.css`
- `css/partner-services.css`
- `css/surprises.css`

## Frontend service modules

- `js/services/corporate.service.js`
- `js/services/delivery.service.js`
- `js/services/gift-circle.service.js`
- `js/services/gift-this.service.js`
- `js/services/location.service.js`
- `js/services/marketplace.service.js`
- `js/services/media.service.js`
- `js/services/message-ai.service.js`
- `js/services/mobility.service.js`
- `js/services/notification.service.js`
- `js/services/rewards.service.js`
- `js/services/support.service.js`
- `js/services/surprise.service.js`
- `js/services/travel.service.js`
- `js/services/wallet.service.js`

## Supabase Edge Function entrypoints

- `supabase/functions/admin-actions/index.ts`
- `supabase/functions/calculate-order-price/index.ts`
- `supabase/functions/create-surprise-order/index.ts`
- `supabase/functions/generate-message/index.ts`
- `supabase/functions/gift-circle/index.ts`
- `supabase/functions/gift-this/index.ts`
- `supabase/functions/partner-webhooks/index.ts`
- `supabase/functions/process-delivery/index.ts`
- `supabase/functions/process-notification-response/index.ts`
- `supabase/functions/regional-support/index.ts`
- `supabase/functions/send-voice-call/index.ts`
- `supabase/functions/upload-gift-media/index.ts`

## Other

- `sitemap` — one-byte file; verify intended format and replace with a valid sitemap or remove it in a deliberate cleanup commit.

## Completion order

Implement in dependency order rather than by folder appearance:

1. Shared frontend contracts, validation, formatting, safe DOM and accessibility foundations.
2. Customer account/session and dashboard integration.
3. Rewario Gifts value funding, reveal, recipient redemption choice, ledger updates and sender/recipient status.
4. Shared wallet and notification service contracts, with provider adapters disabled until separately approved.
5. Rewario Surprises as a separate physical-card order, pricing, address, fulfilment and delivery flow.
6. Marketplace supplier catalogue and merchant redemption boundaries.
7. Gift Circles, Gift This, Media Studio, Message Studio and other optional partner services.
8. Admin, regional support, corporate workflows, rewards and operational reporting.

## Safety and release boundary

All implementation and tests in this stage are development-branch work. This audit does not authorize applying migrations to the connected Supabase project, enabling payment/notification/voice providers, creating production schedules, merging the pull request, or deploying the application. Those actions remain separate release decisions.

## Validation still required

- Re-run the clean local Supabase bootstrap through all 47 migrations after fixing the currency foreign-key mismatch in migration 012.
- Review all remaining migration dependencies and policies as the bootstrap advances.
- Test each implemented frontend service against its Edge Function contract.
- Audit non-empty modules for TODOs, placeholder returns, unhandled errors, unsafe DOM writes, missing auth/authorization and incomplete business logic.
- Do not mark any feature complete based only on a populated file or passing syntax check.
