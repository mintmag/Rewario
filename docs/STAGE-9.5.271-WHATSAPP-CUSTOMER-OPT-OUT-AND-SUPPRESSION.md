# Stage 9.5.271 — WhatsApp Customer Opt-Out and Suppression

## Purpose

Make clear customer requests to stop WhatsApp support messages effective across the Rewario Support Desk. A delivery-window check alone is not permission to send after a customer has opted out.

## Customer commands

The signed Meta inbound webhook recognises only clear, complete text commands:

- Opt out: `STOP`, `STOP ALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REMOVE`, and exact phrases such as `DO NOT MESSAGE ME` or `NO MORE WHATSAPP MESSAGES`.
- Explicitly opt back in: `START`, `UNSTOP`, `SUBSCRIBE`, or `RESUME`.

Matching is Unicode-normalised, case-insensitive and punctuation-tolerant at the end of a command. Ordinary conversation such as “please stop the delivery” or “I cannot start the app” does not change the preference. The matcher intentionally does not use fuzzy or AI classification.

## Enforcement

- Preferences are scoped to the Meta WhatsApp business phone-number ID, customer WhatsApp ID and the support-message purpose.
- A customer opt-out is recorded from a cryptographically verified inbound webhook, alongside the originating provider message ID and timestamp.
- A later explicit opt-in command can restore the support-channel preference. Older/replayed events cannot overwrite a newer preference.
- The outbound WhatsApp support endpoint checks the current preference server-side immediately before it attempts to send. An opt-out blocks the send even if the 24-hour service window is still open.
- The Support Desk shows the current preference and hides the send composer while the customer is opted out.
- Preference events are append-only; preference tables and the RPC are unavailable to browser roles.

## Scope and limitations

This stage governs **WhatsApp support replies** only. It does not claim to manage SMS, email, marketing consent, or Meta's separate marketing-message preference controls. It does not automatically send a confirmation message after STOP or START. No staff UI override can silently clear a customer opt-out.

Only text inbound messages are currently normalised by the communications webhook. Media-only messages are not interpreted as preference commands.

## Operational requirements

No new provider secret is introduced. The existing signed Meta inbound webhook must be active for live preference changes to arrive. The endpoint continues to require the existing `META_APP_SECRET`, `META_WHATSAPP_VERIFY_TOKEN`, Supabase URL and service-role secret. No secret is committed to the repository.

## Verification

- Shared helper tests cover opt-out, opt-in, punctuation, case normalisation and false-positive phrases.
- Architecture regression checks verify webhook persistence, server-side send suppression, private inbox projection and Support Desk display.
- SQL smoke checks verify RLS, service-role-only grants, append-only audit trigger and RPC execution privileges.
- Full clean migration bootstrap expects 122 ordered migrations.

No production migration, Edge Function deployment, Meta webhook activation, outbound message or PR merge is performed by this stage.
