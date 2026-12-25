/**
 * Rewario shared AI Message Studio.
 * Provider credentials and endpoint remain server-side. User text is sent
 * only to the configured provider for this request and is never persisted
 * by this function or included in logs.
 */
import { createEdgeHandler } from "../_shared/edge-handler.ts";
import { requireAuthenticatedUser } from "../_shared/auth.ts";
import { createSupabaseUserClient, createSupabaseServiceRoleClient } from "../_shared/supabase.ts";
import { createSupabaseRateLimitStore } from "../_shared/persistent-stores.ts";
import { getUserRateLimitIdentifier, requireRateLimit, type RateLimitPolicy } from "../_shared/rate-limit.ts";
import { parseJsonRequest } from "../_shared/validation.ts";
import { badRequestResponse, serviceUnavailableResponse, successResponse } from "../_shared/response.ts";
import {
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

  const provider = getProviderConfig();
  if (!provider) {
    return serviceUnavailableResponse(
      "Message assistance is temporarily unavailable. You can still write or edit your message yourself.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  }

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
    if (!response.ok) {
      // Do not forward provider payloads, headers, model metadata or secrets.
      return serviceUnavailableResponse(
        "Message assistance is temporarily unavailable. Please try again or write your message yourself.",
        { requestId: context.requestId, cacheControl: "no-store" },
      );
    }
    let payload: unknown;
    try { payload = await response.json(); } catch {
      return serviceUnavailableResponse("Message assistance returned an unreadable response.", {
        requestId: context.requestId,
        cacheControl: "no-store",
      });
    }
    let message: string;
    try { message = extractMessageStudioText(payload); } catch {
      return serviceUnavailableResponse("Message assistance could not prepare a message. Please try again.", {
        requestId: context.requestId,
        cacheControl: "no-store",
      });
    }
    return successResponse({
      message,
      mode: input.mode,
      editable: true,
      persisted: false,
    }, "Your message draft is ready to edit.", {
      requestId: context.requestId,
      cacheControl: "no-store",
    });
  } catch {
    return serviceUnavailableResponse(
      "Message assistance could not be reached. Please try again or write your message yourself.",
      { requestId: context.requestId, cacheControl: "no-store" },
    );
  } finally {
    clearTimeout(timeout);
  }
}, { functionName: "generate-message", allowedMethods: ["POST"] });

Deno.serve(handler);
