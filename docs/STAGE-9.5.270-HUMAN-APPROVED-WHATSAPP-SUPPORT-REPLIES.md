# Stage 9.5.270 — Human-Approved WhatsApp Support Replies

## Scope
- Adds a staff-only WhatsApp reply endpoint for the existing unified communications inbox.
- Staff must have support-management permission and global Super Admin or an active personal/team assignment.
- Sends only template names configured in the server-side approved-template allowlist. Template names, locales and parameter counts are never accepted from the browser.
- Requires a recent inbound customer WhatsApp message within the 24-hour customer-service window. This implementation deliberately does not send outside that window.
- Every send is explicitly confirmed in Support Desk and audited. Provider uncertainty is never auto-retried.
- Meta delivery callbacks update the send record and append status events.

## Required server secrets (not configured by this stage)
- META_WHATSAPP_ACCESS_TOKEN
- META_WHATSAPP_PHONE_NUMBER_ID
- META_WHATSAPP_GRAPH_API_VERSION
- META_WHATSAPP_SUPPORT_TEMPLATES — JSON object keyed by Rewario template alias. Each entry has `name`, `languageCode`, and `parameterCount`; template names must already be approved in Meta.
- META_APP_SECRET for raw-body signature verification.
- META_WHATSAPP_VERIFY_TOKEN for the inbound communications webhook subscription handshake.
- META_WEBHOOK_VERIFY_TOKEN for the recipient-notification delivery-status callback subscription handshake.
- SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.

## Boundaries
No automatic customer replies, arbitrary free-form WhatsApp sends, template creation/approval, marketing messages, outbound sending outside the 24-hour window, production secret changes, webhook activation, migration application or Edge Function deployment are performed here. Status callbacks are integrated into the existing provider callback endpoint; provider configuration is still an operator activation step.
