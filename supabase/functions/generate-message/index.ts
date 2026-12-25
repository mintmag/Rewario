/**
 * Rewario shared AI Message Studio.
 * External provider credentials remain server-side and optional.
 * The built-in deterministic composer keeps basic drafting available
 * without paid provider credentials or external network calls.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, successResponse } from "../_shared/response.ts";
import {
  buildInternalMessage,
  extractMessageStudioText,
  MessageStudioValidationError,
  buildMessageStudioPrompt,
  parseMessageStudioRequest,
} from "../_shared/message-studio.ts";

const POLICY: RateLimitPolicy = { name: "message-studio-generate", limit: 8, windowSeconds: 900 };
const PROVIDER_TIMEOUT_MS = 20_000;

function getProviderConfig() {
  const endpoint = Deno.env.get("REWARIO_AI_CHAT_COMPLETIONS_URL")?.trim() ?? "";
  const apiKey = Deno.env.get("REWARIO_AI_API_KEY")?.trim() ?? "";
  const model = Deno.env.get("REWARIO_AI_MODEL")?.trim() ?? "";
  if (!endpoint || !apiKey || !model) return null;
  let url: URL;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
  return { endpoint: url.href, apiKey, model };
}

async function tryExternalProvider(input: ReturnType<typeof parseMessageStudioRequest>): Promise<string | null> {
  const provider = getProviderConfig();
  if (!provider) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const response = await fetch(provider.endpoint, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + provider.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        messages: buildMessageStudioPrompt(input),
        temperature: 0.7,
        max_tokens: input.length === "short" ? 180 : input.length === "long" ? 520 : 320,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    let payload: unknown;
    try { payload = await response.json(); } catch { return null; }
    try { return extractMessageStudioText(payload); } catch { return null; }
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

const handler = createEdgeHandler(async (request, context) => {
  const userClient = createSupabaseUserClient(request);
  const user = await requireAuthenticatedUser(request, userClient);
  const service = createSupabaseServiceRoleClient();
  await requireRateLimit({
    policy: POLICY,
    identifier: getUserRateLimitIdentifier(user.id),
    store: createSupabaseRateLimitStore(service),
  });

  let input: ReturnType<typeof parseMessageStudioRequest>;
  try {
    input = parseMessageStudioRequest(await parseJsonRequest(request, 8 * 1024));
  } catch (error) {
    if (error instanceof MessageStudioValidationError) {
      return badRequestResponse(error.message, { requestId: context.requestId });
    }
    throw error;
  }

  const externalMessage = await tryExternalProvider(input);
  const message = externalMessage ?? buildInternalMessage(input);
  const notes: string[] = [];
  if (!externalMessage) {
    notes.push("Prepared with Rewario's built-in writing tools. You can edit the draft before using it.");
  }
  if (input.mode === "refine" && !externalMessage) {
    notes.push("Your original wording has been preserved. The built-in composer does not perform a full rewrite; you can edit the draft yourself or enable advanced writing assistance later.");
  }
  if (!externalMessage && input.language.toLowerCase() !== "english") {
    notes.push("The built-in composer currently drafts in English. A language-capable provider is needed for " + input.language + ".");
  }
  return successResponse({
    message,
    mode: input.mode,
    editable: true,
    persisted: false,
    engine: externalMessage ? "external_provider" : "rewario_internal",
    note: notes.length ? notes.join(" ") : null,
  }, "Your message draft is ready to edit.", {
    requestId: context.requestId,
    cacheControl: "no-store",
  });
}, { functionName: "generate-message", allowedMethods: ["POST"] });

Deno.serve(handler);
