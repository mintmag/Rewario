# Stage 9.5.206 — Internal Message Studio Fallback

## Purpose

Keep basic gift-message drafting available when no external language-model provider is configured. Rewario's internal composer is deterministic application code; it is not represented as a trained language model.

## Runtime behaviour

- The authenticated `generate-message` Edge Function continues to apply the shared persistent rate limit.
- If the optional external chat-completions provider is configured and responds with a valid bounded message, that response is used.
- If provider credentials are absent, the endpoint is invalidly configured, the provider times out, returns a non-success status, or returns invalid content, the internal composer prepares the draft.
- The internal composer uses only the bounded occasion, tone, relationship, language, length and sender notes supplied in the request.
- The built-in composer does not claim to translate non-English output. It tells the user when the requested language needs a language-capable provider.
- In built-in refine mode, the user's draft is preserved and whitespace is normalised. The response explicitly explains that a full semantic rewrite requires advanced writing assistance.
- Generated content remains editable and is not persisted by this endpoint.

## Security and cost boundaries

- Provider credentials remain Supabase Edge Function Secrets; no key is returned to the browser.
- User message content is not written to logs by this function.
- No external provider call or usage charge occurs when provider configuration is absent.
- The endpoint does not initiate gifts, payments, notifications or other transactions.
- Persistent rate limiting remains active for both provider and built-in paths.

## Optional provider configuration

Configure these only when Rewario is ready to use an external language service:

- `REWARIO_AI_CHAT_COMPLETIONS_URL`
- `REWARIO_AI_API_KEY`
- `REWARIO_AI_MODEL`

Store them as Supabase Edge Function Secrets. Never place provider keys in browser code, public repository files, or GitHub Actions unless a CI workflow specifically needs a separate deployment credential.

## Verification

The shared Message Studio tests cover request validation, prompt-injection boundaries, provider response validation, internal generation, bounded output and honest refine-mode behaviour.
