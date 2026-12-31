/**
 * Rewario — Paystack collection adapter.
 *
 * Server-side only. Never import into browser code.
 * This adapter performs provider HTTP operations only; it does not
 * create Rewario payment rows or issue gift value.
 */

export interface PaystackInitializeInput {
  reference: string;
  email: string;
  amountMinor: bigint;
  currency: "NGN";
  callbackUrl?: string;
  channels?: string[];
  metadata?: Record<string, unknown>;
}

export interface PaystackCheckout {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export interface PaystackVerifiedTransaction {
  id: number;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  paidAt: string | null;
  channel: string | null;
  customerEmail: string | null;
}

type PaystackEnvelope<T> = {
  status: boolean;
  message?: string;
  data?: T;
};

type PaystackFetch = typeof fetch;

function validateSecretKey(value: string | undefined): string {
  const secret = value?.trim() ?? "";
  if (!/^sk_(test|live)_[A-Za-z0-9_-]{4,}$/.test(secret)) {
    throw new Error("Paystack secret key is missing or has an unsupported key type.");
  }
  return secret;
}

function readSecret(): string {
  let value: string | undefined;
  try {
    value = Deno.env.get("PAYSTACK_SECRET_KEY")?.trim();
  } catch {
    value = undefined;
  }
  return validateSecretKey(value);
}

function validReference(value: string): boolean {
  return /^[A-Za-z0-9.=-]{8,100}$/.test(value);
}

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function request<T>(
  path: string,
  init: RequestInit,
  secret: string,
  fetcher: PaystackFetch,
): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(`https://api.paystack.co${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...init.headers,
      },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("Unable to reach the payment provider.");
  }

  let payload: PaystackEnvelope<T>;
  try {
    payload = await response.json() as PaystackEnvelope<T>;
  } catch {
    throw new Error("Payment provider returned an invalid response.");
  }

  if (!response.ok || payload.status !== true || payload.data === undefined) {
    throw new Error("Payment provider rejected the request.");
  }
  return payload.data;
}

export function createPaystackAdapter(
  options: {
    secretKey?: string;
    webhookSigningSecret?: string;
    fetcher?: PaystackFetch;
  } = {},
) {
  const fetcher = options.fetcher ?? fetch;

  const secret = (): string => {
    const supplied = options.secretKey?.trim();
    if (supplied) return validateSecretKey(supplied);
    return readSecret();
  };

  const webhookSecret = (): string => {
    let value = options.webhookSigningSecret?.trim();
    if (!value) {
      try {
        value = Deno.env.get("PAYSTACK_WEBHOOK_SIGNING_SECRET")?.trim();
      } catch {
        value = undefined;
      }
    }
    if (!value || !value.startsWith("whsec_") || value.length < 12) {
      throw new Error("Paystack webhook signing is not configured correctly.");
    }
    return value;
  };

  async function hmacSha512(keyText: string, payload: Uint8Array): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(keyText),
      { name: "HMAC", hash: "SHA-512" },
      false,
      ["sign"],
    );
    return new Uint8Array(
      await crypto.subtle.sign("HMAC", key, payload.slice().buffer as ArrayBuffer),
    );
  }

  function constantTimeHexMatch(expected: Uint8Array, receivedHex: string): boolean {
    if (!/^[a-f0-9]{128}$/i.test(receivedHex)) return false;
    const received = Uint8Array.from(
      receivedHex.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)),
    );
    let mismatch = expected.length ^ received.length;
    for (let i = 0; i < expected.length; i++) mismatch |= expected[i] ^ received[i];
    return mismatch === 0;
  }

  return {
    async initialize(input: PaystackInitializeInput): Promise<PaystackCheckout> {
      if (!validReference(input.reference)) {
        throw new Error("Invalid payment reference.");
      }
      if (!validEmail(input.email)) throw new Error("A valid customer email is required.");
      if (input.amountMinor <= 0n || input.amountMinor > 9_223_372_036_854_775_807n) {
        throw new Error("Payment amount is outside the supported range.");
      }
      if (input.currency !== "NGN") throw new Error("Unsupported Paystack currency.");
      if (input.callbackUrl) {
        const url = new URL(input.callbackUrl);
        if (url.protocol !== "https:") throw new Error("Payment callback must use HTTPS.");
      }

      const body: Record<string, unknown> = {
        reference: input.reference,
        email: input.email,
        amount: input.amountMinor.toString(),
        currency: input.currency,
      };
      if (input.callbackUrl) body.callback_url = input.callbackUrl;
      if (input.channels?.length) body.channels = input.channels;
      if (input.metadata) body.metadata = input.metadata;

      const data = await request<{
        authorization_url: string;
        access_code: string;
        reference: string;
      }>("/transaction/initialize", {
        method: "POST",
        body: JSON.stringify(body),
      }, secret(), fetcher);

      let checkoutUrl: URL | null = null;
      try {
        checkoutUrl = new URL(data.authorization_url);
      } catch {
        // Invalid provider URLs are rejected before they can be returned.
      }
      if (
        !checkoutUrl ||
        checkoutUrl.protocol !== "https:" ||
        checkoutUrl.hostname !== "checkout.paystack.com" ||
        checkoutUrl.username !== "" ||
        checkoutUrl.password !== "" ||
        checkoutUrl.port !== "" ||
        checkoutUrl.pathname.length <= 1 ||
        typeof data.access_code !== "string" ||
        data.access_code.length === 0 ||
        data.reference !== input.reference
      ) {
        throw new Error("Payment provider returned an invalid checkout session.");
      }

      return {
        authorizationUrl: data.authorization_url,
        accessCode: data.access_code,
        reference: data.reference,
      };
    },

    async verify(reference: string): Promise<PaystackVerifiedTransaction> {
      if (!validReference(reference)) throw new Error("Invalid payment reference.");
      const data = await request<{
        id: number;
        reference: string;
        status: string;
        amount: number;
        currency: string;
        paid_at?: string | null;
        channel?: string | null;
        customer?: { email?: string | null };
      }>(
        `/transaction/verify/${encodeURIComponent(reference)}`,
        { method: "GET" },
        secret(),
        fetcher,
      );

      if (
        !Number.isSafeInteger(data.id) ||
        data.reference !== reference ||
        !Number.isSafeInteger(data.amount) ||
        data.amount <= 0 ||
        typeof data.status !== "string" ||
        typeof data.currency !== "string"
      ) {
        throw new Error("Payment provider returned invalid verification data.");
      }

      return {
        id: data.id,
        reference: data.reference,
        status: data.status,
        amount: data.amount,
        currency: data.currency,
        paidAt: data.paid_at ?? null,
        channel: data.channel ?? null,
        customerEmail: data.customer?.email ?? null,
      };
    },

    async verifyLegacyWebhookSignature(
      rawBody: Uint8Array,
      receivedHex: string,
    ): Promise<boolean> {
      if (!/^[a-f0-9]{128}$/i.test(receivedHex)) return false;
      return constantTimeHexMatch(await hmacSha512(secret(), rawBody), receivedHex);
    },

    /**
     * Verify Paystack's timestamped webhook signature against the exact raw
     * body. During signing-secret rotation Paystack may send multiple v1
     * signatures; any valid signature is accepted. Timestamp tolerance is
     * five minutes in either direction.
     */
    async verifyWebhookSignature(
      rawBody: Uint8Array,
      header: string,
      nowSeconds = Math.floor(Date.now() / 1000),
    ): Promise<boolean> {
      if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) return false;
      const parts = header.split(",").map((part) => part.trim());
      const timestamps = parts
        .filter((part) => part.startsWith("t="))
        .map((part) => part.slice(2));
      if (timestamps.length !== 1 || !/^\d{1,12}$/.test(timestamps[0])) return false;

      const timestamp = Number(timestamps[0]);
      if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) {
        return false;
      }

      const signatures = parts
        .filter((part) => part.startsWith("v1="))
        .map((part) => part.slice(3))
        .map((value) => {
          const separator = value.indexOf(":");
          if (separator < 1) return null;
          const keyId = value.slice(0, separator);
          const signature = value.slice(separator + 1);
          if (!/^whk_[A-Za-z0-9_-]{4,100}$/.test(keyId) || !/^[a-f0-9]{128}$/i.test(signature)) {
            return null;
          }
          return signature;
        })
        .filter((value): value is string => value !== null);

      if (signatures.length === 0) return false;
      const prefix = new TextEncoder().encode(`${timestamp}.`);
      const signedBody = new Uint8Array(prefix.length + rawBody.length);
      signedBody.set(prefix, 0);
      signedBody.set(rawBody, prefix.length);
      const expected = await hmacSha512(webhookSecret(), signedBody);
      let matched = false;
      for (const signature of signatures) {
        matched = constantTimeHexMatch(expected, signature) || matched;
      }
      return matched;
    },
  };
}
