# Stage 9.5.110 — Shared AI Message Studio foundation

## Scope

Implement the first shared, optional AI-assisted message composition path for Rewario Gifts. The same service contract is intended for reuse by Rewario Surprises and other approved gifting journeys. This stage does not replace user-written messages and does not store message content.

## Implemented in this repository branch

- Strict request contract with allow-listed mode, tone and length values, bounded context fields, unknown-field rejection and a required draft for refine mode.
- Prompt construction instructs the model to treat sender-provided context as untrusted content, preserve supplied facts and avoid inventing events, promises or memories.
- Authenticated Edge Function with persistent per-user rate limiting.
- Server-only provider configuration through `REWARIO_AI_CHAT_COMPLETIONS_URL`, `REWARIO_AI_API_KEY` and `REWARIO_AI_MODEL`. The endpoint must be HTTPS. Credentials are never returned to the browser.
- Provider timeout, response validation, bounded output, safe generic provider errors and no provider payload logging.
- Browser service module and optional create/refine controls on the Rewario Gifts sender form. Generated text is inserted into the editable message field only after a successful response.
- User-written messages remain available without AI. If provider settings are absent or unavailable, the form remains usable and the message is not overwritten.
- Deno regression tests for request validation, unknown fields, bounds, prompt-injection boundary, fact preservation and provider output validation.

## Privacy and security boundaries

- The Edge Function requires a verified Supabase user JWT.
- Rate limiting is persistent and keyed to the verified user.
- No sender message or context is persisted by this feature or written to application logs.
- Sender-provided context is sent to the separately configured AI provider to generate the requested draft. Do not include sensitive personal, payment, authentication or gift-secret data in the prompt.
- Provider credentials are server-side secrets only. Never add them to `js/runtime-config.js`, browser bundles, repository files or logs.
- No automatic send, gift creation, payment or recipient notification is triggered by generating a message.
- The user must review and edit the generated draft before submitting the gift.

## Provider activation

The code does not activate an AI provider or create credentials. The deployment operator must deliberately configure the three server-side environment variables in the intended Supabase project and review the provider's privacy/retention terms before enabling this feature. If the variables are missing, the endpoint fails closed with a customer-safe unavailable response.

## Verification boundary

The regression test file is committed and included in the shared Deno test workflow. CI must pass before this stage is accepted. No live Supabase migration, Edge Function deployment, provider secret, payment setting or production data was changed by this stage.
