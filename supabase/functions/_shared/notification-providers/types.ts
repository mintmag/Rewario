/**
 * Rewario — notification provider adapter contract.
 */

export interface NotificationSendResult {
  providerMessageId: string;
  accepted: boolean;
}

export class NotificationProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;
  readonly httpStatus?: number;

  constructor(
    message: string,
    options: {
      code: string;
      retryable: boolean;
      outcomeUnknown?: boolean;
      httpStatus?: number;
    },
  ) {
    super(message);
    this.name = "NotificationProviderError";
    this.code = options.code;
    this.retryable = options.retryable;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
    this.httpStatus = options.httpStatus;
  }
}

export type FetchLike = typeof fetch;

export function assertE164(value: string): void {
  if (!/^\+[1-9]\d{7,14}$/.test(value)) {
    throw new NotificationProviderError("The notification phone destination is invalid.", {
      code: "INVALID_DESTINATION",
      retryable: false,
    });
  }
}

export function assertEmail(value: string): void {
  if (
    value.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  ) {
    throw new NotificationProviderError("The notification email destination is invalid.", {
      code: "INVALID_DESTINATION",
      retryable: false,
    });
  }
}

export function assertHttpsEndpoint(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new NotificationProviderError("The notification provider endpoint is invalid.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new NotificationProviderError("The notification provider endpoint must be a clean HTTPS URL.", {
      code: "PROVIDER_CONFIGURATION_ERROR",
      retryable: false,
    });
  }
  return url;
}

export async function parseProviderResponse(
  response: Response,
): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new NotificationProviderError("The notification provider returned an unreadable response.", {
      code: "PROVIDER_INVALID_RESPONSE",
      retryable: response.status === 429,
      outcomeUnknown: response.status >= 500,
      httpStatus: response.status,
    });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new NotificationProviderError("The notification provider returned an invalid response.", {
      code: "PROVIDER_INVALID_RESPONSE",
      retryable: response.status === 429,
      outcomeUnknown: response.status >= 500,
      httpStatus: response.status,
    });
  }
  return value as Record<string, unknown>;
}

export function classifyHttpFailure(status: number): {
  retryable: boolean;
  outcomeUnknown: boolean;
  code: string;
} {
  if (status === 429) {
    return { retryable: true, outcomeUnknown: false, code: "PROVIDER_RATE_LIMITED" };
  }
  if (status >= 500) {
    return { retryable: false, outcomeUnknown: true, code: "PROVIDER_SERVER_ERROR" };
  }
  return { retryable: false, outcomeUnknown: false, code: "PROVIDER_REJECTED_REQUEST" };
}
