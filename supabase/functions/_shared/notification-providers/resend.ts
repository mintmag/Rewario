/**
 * Rewario — Resend transactional email adapter.
 *
 * Uses provider-side Idempotency-Key support for safe duplicate suppression.
 */

import {
  assertEmail,
  NotificationProviderError,
  parseProviderResponse,
  classifyHttpFailure,
  type FetchLike,
  type NotificationSendResult,
} from "./types.ts";

export interface ResendEmailConfig {
  apiKey: string;
  from: string;
  fetchImpl?: FetchLike;
}

export interface ResendEmailRequest {
  to: string;
  subject: string;
  html: string;
  text?: string;
  idempotencyKey: string;
}

export function createResendEmailAdapter(config: ResendEmailConfig) {
  if (!config.apiKey.trim() || !config.from.trim()) {
    throw new NotificationProviderError("Resend email configuration is incomplete.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }

  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    async send(request: ResendEmailRequest): Promise<NotificationSendResult> {
      assertEmail(request.to);
      if (
        !request.subject.trim() ||
        request.subject.length > 200 ||
        !request.html.trim() ||
        request.html.length > 100_000 ||
        request.idempotencyKey.length < 8 ||
        request.idempotencyKey.length > 256
      ) {
        throw new NotificationProviderError("Resend email content or idempotency key is invalid.", {
          code: "INVALID_MESSAGE",
          retryable: false,
        });
      }

      let response: Response;
      try {
        response = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": request.idempotencyKey,
          },
          body: JSON.stringify({
            from: config.from,
            to: [request.to],
            subject: request.subject,
            html: request.html,
            ...(request.text ? { text: request.text } : {}),
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new NotificationProviderError(
          "Resend email request outcome is unknown; retry with the same idempotency key.",
          {
            code: "PROVIDER_NETWORK_OUTCOME_UNKNOWN",
            retryable: true,
            outcomeUnknown: true,
          },
        );
      }

      let body: Record<string, unknown>;
      try {
        body = await parseProviderResponse(response);
      } catch (error) {
        if (error instanceof NotificationProviderError && error.outcomeUnknown) {
          throw new NotificationProviderError(
            "Resend email outcome is uncertain; retry only with the same idempotency key.",
            {
              code: error.code,
              retryable: true,
              outcomeUnknown: true,
              httpStatus: error.httpStatus,
            },
          );
        }
        throw error;
      }
      if (!response.ok) {
        const failure = classifyHttpFailure(response.status);
        throw new NotificationProviderError("Resend rejected the email request.", {
          ...failure,
          retryable: failure.outcomeUnknown || failure.retryable,
          httpStatus: response.status,
        });
      }

      const messageId = body.id;
      if (typeof messageId !== "string" || !messageId.trim()) {
        throw new NotificationProviderError("Resend did not return an email identifier.", {
          code: "PROVIDER_INVALID_RESPONSE",
          retryable: true,
          outcomeUnknown: true,
          httpStatus: response.status,
        });
      }

      return { providerMessageId: messageId, accepted: true };
    },
  };
}
