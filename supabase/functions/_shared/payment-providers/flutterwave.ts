/**
 * Rewario — Flutterwave collection adapter (secondary provider).
 *
 * Server-side only. This adapter never creates Rewario payment rows,
 * changes payment status, or issues gift value. It uses Flutterwave
 * Standard hosted checkout and server-side verification by reference.
 */

export interface FlutterwaveInitializeInput {
  reference: string;
  email: string;
  amountMinor: bigint;
  currency: "NGN";
  redirectUrl: string;
  metadata?: Record<string, unknown>;
}

export interface FlutterwaveCheckout {
  checkoutUrl: string;
  reference: string;
}

export interface FlutterwaveVerifiedTransaction {
  id: number;
  reference: string;
  status: string;
  amountMinor: bigint;
  currency: string;
  customerEmail: string | null;
}

type FlutterwaveFetch = typeof fetch;

type FlutterwaveEnvelope<T> = {
  status: string;
  message?: string;
  data?: T;
};

function validReference(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,100}$/.test(value);
}

function validEmail(value: string): boolean {
  return value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function readSecret(): string {
  const value = Deno.env.get("FLUTTERWAVE_SECRET_KEY")?.trim();
  if (!value) throw new Error("Flutterwave is not configured.");
  return value;
}

function amountMinorToMajor(amountMinor: bigint): string {
  if (amountMinor <= 0n || amountMinor > 9_223_372_036_854_775_807n) {
    throw new Error("Payment amount is outside the supported range.");
  }
  const whole = amountMinor / 100n;
  const fraction = (amountMinor % 100n).toString().padStart(2, "0");
  return `${whole}.${fraction}`;
}

function amountMajorToMinor(value: unknown): bigint {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error("Flutterwave returned an invalid transaction amount.");
  }
  const text = String(value);
  if (!/^\d{1,15}(?:\.\d{1,2})?$/.test(text)) {
    throw new Error("Flutterwave returned an invalid transaction amount.");
  }
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function exactCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "checkout.flutterwave.com" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      url.pathname.startsWith("/v3/hosted/pay/") &&
      url.pathname.length > "/v3/hosted/pay/".length;
  } catch {
    return false;
  }
}

/** Accept only Flutterwave's official hosted-checkout URL. */
export function isFlutterwaveCheckoutUrl(value: unknown): value is string {
  return exactCheckoutUrl(value);
}

export function createFlutterwaveAdapter(options: {
  secretKey?: string;
  webhookSecretHash?: string;
  fetcher?: FlutterwaveFetch;
} = {}) {
  const fetcher = options.fetcher ?? fetch;
  const secret = () => options.secretKey?.trim() || readSecret();

  async function request<T>(
    path: string,
    init: RequestInit,
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetcher(`https://api.flutterwave.com/v3${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${secret()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...init.headers,
        },
      });
      let envelope: FlutterwaveEnvelope<T>;
      try {
        envelope = await response.json() as FlutterwaveEnvelope<T>;
      } catch {
        throw new Error("Flutterwave returned an invalid response.");
      }
      if (!response.ok || envelope.status !== "success" || envelope.data === undefined) {
        throw new Error("Flutterwave rejected the request.");
      }
      return envelope.data;
    } catch (error) {
      if (error instanceof Error && error.message === "Flutterwave rejected the request.") {
        throw error;
      }
      throw new Error("Flutterwave is temporarily unavailable.");
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async initialize(input: FlutterwaveInitializeInput): Promise<FlutterwaveCheckout> {
      if (!validReference(input.reference)) throw new Error("Invalid payment reference.");
      if (!validEmail(input.email)) throw new Error("A valid customer email is required.");
      if (input.currency !== "NGN") throw new Error("Unsupported Flutterwave currency.");
      if (input.amountMinor <= 0n || input.amountMinor > 9_223_372_036_854_775_807n) {
        throw new Error("Payment amount is outside the supported range.");
      }
      let redirect: URL;
      try {
        redirect = new URL(input.redirectUrl);
      } catch {
        throw new Error("Flutterwave redirect URL is invalid.");
      }
      if (redirect.protocol !== "https:" || redirect.username || redirect.password) {
        throw new Error("Flutterwave redirect URL must use HTTPS.");
      }

      const data = await request<{ link?: unknown }>("/payments", {
        method: "POST",
        body: JSON.stringify({
          tx_ref: input.reference,
          amount: amountMinorToMajor(input.amountMinor),
          currency: input.currency,
          redirect_url: redirect.toString(),
          customer: { email: input.email },
          meta: input.metadata ?? {},
        }),
      });

      if (!exactCheckoutUrl(data.link)) {
        throw new Error("Flutterwave returned an invalid checkout session.");
      }
      return { checkoutUrl: data.link, reference: input.reference };
    },

    async verifyByReference(reference: string): Promise<FlutterwaveVerifiedTransaction> {
      if (!validReference(reference)) throw new Error("Invalid payment reference.");
      const query = new URLSearchParams({ tx_ref: reference });
      const data = await request<{
        id: number;
        tx_ref: string;
        status: string;
        amount: string | number;
        currency: string;
        customer?: { email?: string | null };
      }>(`/transactions/verify_by_reference?${query.toString()}`, {
        method: "GET",
      });

      if (
        !Number.isSafeInteger(data.id) ||
        data.id <= 0 ||
        data.tx_ref !== reference ||
        typeof data.status !== "string" ||
        typeof data.currency !== "string"
      ) {
        throw new Error("Flutterwave returned invalid verification data.");
      }

      return {
        id: data.id,
        reference: data.tx_ref,
        status: data.status,
        amountMinor: amountMajorToMinor(data.amount),
        currency: data.currency,
        customerEmail: data.customer?.email ?? null,
      };
    },

    verifyLegacyWebhookSecretHash(receivedHash: string | null): boolean {
      const expected = options.webhookSecretHash?.trim() ||
        Deno.env.get("FLUTTERWAVE_WEBHOOK_SECRET_HASH")?.trim() || "";
      if (!expected || !receivedHash || expected.length !== receivedHash.length) return false;
      let mismatch = 0;
      for (let index = 0; index < expected.length; index++) {
        mismatch |= expected.charCodeAt(index) ^ receivedHash.charCodeAt(index);
      }
      return mismatch === 0;
    },

    async verifyWebhookSignature(
      rawBody: Uint8Array,
      receivedSignature: string | null,
    ): Promise<boolean> {
      const secretHash = options.webhookSecretHash?.trim() ||
        Deno.env.get("FLUTTERWAVE_WEBHOOK_SECRET_HASH")?.trim() || "";
      if (!secretHash || !receivedSignature || receivedSignature.length > 256) return false;

      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secretHash),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const digest = new Uint8Array(
        await crypto.subtle.sign("HMAC", key, rawBody.slice().buffer as ArrayBuffer),
      );
      const expected = btoa(Array.from(digest, (byte) => String.fromCharCode(byte)).join(""));
      if (expected.length !== receivedSignature.length) return false;
      let mismatch = 0;
      for (let index = 0; index < expected.length; index++) {
        mismatch |= expected.charCodeAt(index) ^ receivedSignature.charCodeAt(index);
      }
      return mismatch === 0;
    },
  };
}
