/**
 * Rewario — Meta WhatsApp Cloud API adapter.
 *
 * Sends only approved template messages. Free-form business-initiated
 * messages are intentionally not exposed by this adapter.
 */

import {
  assertE164,
  NotificationProviderError,
  parseProviderResponse,
  classifyHttpFailure,
  type FetchLike,
  type NotificationSendResult,
} from "./types.ts";

export interface MetaWhatsAppConfig {
  accessToken: string;
  phoneNumberId: string;
  graphApiVersion: string;
  fetchImpl?: FetchLike;
}

export interface WhatsAppTemplateParameter {
  type: "text";
  text: string;
}

export interface MetaWhatsAppTemplateRequest {
  to: string;
  templateName: string;
  languageCode: string;
  bodyParameters: WhatsAppTemplateParameter[];
  idempotencyReference: string;
}

export function createMetaWhatsAppAdapter(config: MetaWhatsAppConfig) {
  if (
    !config.accessToken.trim() ||
    !/^\d{5,30}$/.test(config.phoneNumberId) ||
    !/^v\d+\.0$/.test(config.graphApiVersion)
  ) {
    throw new NotificationProviderError("Meta WhatsApp configuration is incomplete.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }

  const fetchImpl = config.fetchImpl ?? fetch;

  return {
    async sendTemplate(
      request: MetaWhatsAppTemplateRequest,
    ): Promise<NotificationSendResult> {
      assertE164(request.to);
      if (
        !/^[a-z0-9_]{2,128}$/.test(request.templateName) ||
        !/^[a-z]{2}_[A-Z]{2}$/.test(request.languageCode) ||
        request.bodyParameters.length > 20 ||
        !/^[A-Za-z0-9._:-]{8,128}$/.test(request.idempotencyReference)
      ) {
        throw new NotificationProviderError("WhatsApp template request is invalid.", {
          code: "INVALID_MESSAGE",
          retryable: false,
        });
      }
      for (const parameter of request.bodyParameters) {
        if (parameter.type !== "text" || parameter.text.length > 1024) {
          throw new NotificationProviderError("WhatsApp template parameter is invalid.", {
            code: "INVALID_MESSAGE",
            retryable: false,
          });
        }
      }

      const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${config.phoneNumberId}/messages`;
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${config.accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: request.to.replace(/^\+/, ""),
            type: "template",
            biz_opaque_callback_data: request.idempotencyReference,
            template: {
              name: request.templateName,
              language: { code: request.languageCode },
              components: request.bodyParameters.length
                ? [{
                  type: "body",
                  parameters: request.bodyParameters,
                }]
                : [],
            },
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new NotificationProviderError(
          "WhatsApp request outcome is unknown; reconcile the callback reference before retrying.",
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
        throw new NotificationProviderError("Meta WhatsApp rejected the template message.", {
          ...failure,
          httpStatus: response.status,
        });
      }

      const messages = body.messages;
      const first = Array.isArray(messages) ? messages[0] : null;
      const messageId = typeof first === "object" && first !== null
        ? (first as Record<string, unknown>).id
        : null;
      if (typeof messageId !== "string" || !messageId.startsWith("wamid")) {
        throw new NotificationProviderError("Meta WhatsApp did not return a message identifier.", {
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
