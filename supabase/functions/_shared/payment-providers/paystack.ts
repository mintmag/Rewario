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

function readSecret(): string {
  let value: string | undefined;
  try {
    value = Deno.env.get("PAYSTACK_SECRET_KEY")?.trim();
  } catch {
    value = undefined;
  }
  if (!value) throw new Error("Paystack is not configured.");
  return value;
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
  options: { secretKey?: string; fetcher?: PaystackFetch } = {},
) {
  const fetcher = options.fetcher ?? fetch;

  const secret = (): string => {
    const supplied = options.secretKey?.trim();
    if (supplied) return supplied;
    return readSecret();
  };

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

      if (
        typeof data.authorization_url !== "string" ||
        !data.authorization_url.startsWith("https://checkout.paystack.com/") ||
        typeof data.access_code !== "string" ||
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
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret()),
        { name: "HMAC", hash: "SHA-512" },
        false,
        ["sign"],
      );
      const expected = new Uint8Array(
        await crypto.subtle.sign("HMAC", key, rawBody.slice().buffer as ArrayBuffer),
      );
      const received = Uint8Array.from(
        receivedHex.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)),
      );
      let mismatch = expected.length ^ received.length;
      for (let i = 0; i < expected.length; i++) {
        mismatch |= expected[i] ^ received[i];
      }
      return mismatch === 0;
    },
  };
}
