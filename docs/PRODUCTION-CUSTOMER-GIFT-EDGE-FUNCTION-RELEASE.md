# Rewario customer gift Edge Function release

The customer send-gift page depends on these authenticated Edge Functions:

- `create-gift` — creates an unfunded digital gift draft.
- `list-digital-envelope-catalogue` — returns the published envelope designs.
- `generate-message` — authenticated AI Message Studio endpoint.
- `upload-gift-media` — prepares and confirms private voice/video uploads.
- `upload-recipient-portrait` — prepares private recipient-photo uploads.

The live Rewario Supabase project previously returned an empty Edge Function list. The page's `Failed to send a request to the Edge Function` message is therefore consistent with a missing production deployment. The frontend cannot repair that deployment state.

## Controlled production release

Run **Rewario Customer Gift Edge Function Release** from GitHub Actions on the approved `main` branch. Confirm the project reference exactly as `ooofhmczghtfziwefhpq`. The workflow deploys only the five customer gift functions above and keeps JWT verification enabled according to `supabase/config.toml`.

The CORS shared module has a strict fallback allowlist for `https://rewario.vercel.app`. Additional owned production origins should be added explicitly through the `REWARIO_ALLOWED_ORIGINS` Supabase Edge Function secret. Wildcard origins must not be used.

## AI Message Studio provider configuration

The `generate-message` function is deliberately provider-neutral. To enable actual generation, configure these Supabase Edge Function secrets:

- `REWARIO_AI_CHAT_COMPLETIONS_URL` — HTTPS OpenAI-compatible chat-completions endpoint.
- `REWARIO_AI_API_KEY` — private provider key.
- `REWARIO_AI_MODEL` — provider model identifier.

Until all three are configured, the AI endpoint safely returns a service-unavailable response and users can still write their own messages. Never expose the key in client-side JavaScript, HTML, Vercel public variables or Git history.

## Safety boundary

Creating a draft does not fund it, issue Rewario Credit, activate it, or send recipient credentials. Payment and gift activation remain separate release gates.
