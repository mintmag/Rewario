/**
 * Rewario — Termii SMS adapter.
 *
 * No credential is read from a request body. Inject server-side configuration.
 * Termii's current Connections SMS endpoint expects API key, destination,
 * sender/vendor details and message in the JSON body.
 */

import {
  assertE164,
  NotificationProviderError,
  parseProviderResponse,
  classifyHttpFailure,
  type FetchLike,
  type NotificationSendResult,
} from "./types.ts";

export interface TermiiSmsConfig {
  apiKey: string;
  senderId: string;
  from: string;
  apiBaseUrl: string;
  fetchImpl?: FetchLike;
}

export interface TermiiSmsRequest {
  to: string;
  message: string;
  route?: "generic" | "dnd";
}

export function createTermiiSmsAdapter(config: TermiiSmsConfig) {
  if (!config.apiKey.trim() || !config.senderId.trim() || !config.from.trim()) {
    throw new NotificationProviderError("Termii SMS configuration is incomplete.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }
  let base: URL;
  try {
    base = new URL(config.apiBaseUrl);
  } catch {
    throw new NotificationProviderError("Termii API base URL is invalid.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new NotificationProviderError("Termii API base URL must use HTTPS.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }

  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    async send(request: TermiiSmsRequest): Promise<NotificationSendResult> {
      assertE164(request.to);
      if (!request.message.trim() || request.message.length > 1600) {
        throw new NotificationProviderError("Termii SMS message must contain 1–1,600 characters.", {
          code: "INVALID_MESSAGE",
          retryable: false,
        });
      }

      const endpoint = new URL("/api/v1/connections/sms/send", base);
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: config.apiKey,
            to: request.to,
            from: config.from,
            message: request.message,
            sender_id: config.senderId,
            route: request.route ?? "generic",
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new NotificationProviderError(
          "Termii SMS request outcome is unknown; reconcile before retrying.",
          {
            code: "PROVIDER_NETWORK_OUTCOME_UNKNOWN",
            retryable: false,
            outcomeUnknown: true,
          },
        );
      }

      const body = await parseProviderResponse(response);
      if (!response.ok) {
        const failure = classifyHttpFailure(response.status);
        throw new NotificationProviderError("Termii rejected the SMS request.", {
          ...failure,
          httpStatus: response.status,
        });
      }

      const messageId = body.message_id;
      if (typeof messageId !== "string" || !messageId.trim()) {
        throw new NotificationProviderError("Termii did not return a message identifier.", {
          code: "PROVIDER_INVALID_RESPONSE",
          retryable: false,
          outcomeUnknown: true,
          httpStatus: response.status,
        });
      }

      return { providerMessageId: messageId, accepted: true };
    },
  };
}
