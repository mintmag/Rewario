# Stage 9.5.262 — Rewario Communications Intelligence Boundaries

## Objective
Establish the central Intelligence Core policies for email and WhatsApp as managed Rewario communication channels.

## Existing foundations
- Rewario already has a Resend email notification adapter.
- Rewario already has a Meta WhatsApp Cloud API adapter, currently restricted to approved template messages.
- Customer support intake, case assignment and staff reply workflows already exist.
- These notification adapters do not, by themselves, provide a shared inbox, inbound conversation ingestion, mailbox synchronisation or an AI agent.

## Added policy tasks
- Email intake classification and authorised thread summaries.
- Email reply drafting without sending.
- Email sending only after explicit operator approval through the existing authorised provider integration.
- WhatsApp intake classification and reply drafting.
- WhatsApp template sending only after explicit operator approval, valid consent and provider-policy checks.

## Non-negotiable controls
- Derive actor identity from verified Supabase Auth and live permission/scope checks; never trust browser role claims.
- Keep mailbox and conversation reads restricted to the operator's assigned cases or explicitly authorised scope.
- Exclude private internal notes from customer-facing drafts and summaries.
- Preserve opt-in/opt-out and consent evidence for messaging; honour WhatsApp template and conversation-window rules.
- Do not autonomously issue refunds, alter gift balances, change recipient identity, approve merchants/suppliers, make delivery promises or modify orders.
- Keep outbound message content reviewable and record the approving operator, provider message identifier, outcome and relevant audit reference.
- Unknown provider outcomes must be reconciled before retrying to avoid duplicate messages.

## Delivery boundary
This stage adds task-policy boundaries and regression coverage only. It does not connect a mailbox, create an inbound email/WhatsApp webhook, enable autonomous sending, add provider secrets, deploy Edge Functions or perform a database migration. The next implementation stage must build a scoped communications inbox and inbound webhook/event normalisation before any live channel operation.
