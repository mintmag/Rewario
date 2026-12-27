/**
 * Rewario VTpass adapter — server-side only.
 * Sandbox is the only supported environment in this integration stage.
 * Never import this module into browser code. Re-query an uncertain request;
 * never submit a second purchase while the first request may have reached VTpass.
 */
const SANDBOX_BASE_URL = "https://sandbox.vtpass.com/api";
const LIVE_BASE_URL = "https://vtpass.com/api";

const NETWORKS = Object.freeze({
  mtn: { airtime: "mtn", data: "mtn-data" },
  airtel: { airtime: "airtel", data: "airtel-data" },
  glo: { airtime: "glo", data: "glo-data" },
  "9mobile": { airtime: "etisalat", data: "etisalat-data" },
});
type NetworkCode = keyof typeof NETWORKS;
type ProviderStatus = "success" | "failed" | "pending" | "unknown";
type ProviderResult = {
  requestId: string;
  status: ProviderStatus;
  providerCode: string;
  description: string;
  providerTransactionId: string | null;
  productName: string | null;
};
type Bundle = { code: string; name: string; amountNaira: number; fixedPrice: boolean };
type PurchaseInput = {
  network: NetworkCode | string;
  phone: string;
  amount: number;
  requestId?: string;
  variationCode?: string;
};
type AdapterOptions = {
  fetcher?: typeof fetch;
  environment?: string;
  baseUrl?: string;
  apiKey?: string;
  publicKey?: string;
  secretKey?: string;
  timeoutMs?: number;
};
type VtpassPayload = Record<string, any>;

class VtpassRequestError extends Error {
  code: string;
  outcome: "unknown";
  requestId?: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "VtpassRequestError";
    this.code = code;
    this.outcome = "unknown";
  }
}

function readEnv(name: string): string {
  try { return Deno.env.get(name)?.trim() ?? ""; } catch { return ""; }
}
function required(value: string, label: string): string {
  if (!value) throw new Error(label + " is not configured.");
  return value;
}
function normalizePhone(value: string): string {
  const digits = String(value ?? "").replace(/[\s()-]/g, "");
  const normalized = digits.startsWith("+234") ? "0" + digits.slice(4) : digits;
  if (!/^0(?:70|80|81|90|91)\d{8}$/.test(normalized)) {
    throw new TypeError("Enter a valid Nigerian mobile number.");
  }
  return normalized;
}
function assertRequestId(value: string): string {
  if (typeof value !== "string" || !/^\d{12}[A-Za-z0-9_-]{1,32}$/.test(value)) {
    throw new TypeError("A valid VTpass request reference is required.");
  }
  return value;
}

/** VTpass requires YYYYMMDDHHmm in Africa/Lagos followed by unique characters. */
export function createVtpassRequestId(
  now: Date = new Date(),
  suffix: string = crypto.randomUUID().replaceAll("-", ""),
): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  const prefix = part("year") + part("month") + part("day") + part("hour") + part("minute");
  const id = prefix + String(suffix).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return assertRequestId(id);
}

function normalizeStatus(payload: VtpassPayload): ProviderStatus {
  const code = String(payload?.code ?? "");
  const raw = String(payload?.content?.transactions?.status ?? "").toLowerCase();
  if (["delivered", "successful", "success"].includes(raw) && code === "000") return "success";
  if (["failed", "reversed", "refunded"].includes(raw) || code === "016") return "failed";
  if (["pending", "processing", "initiated", "in progress"].includes(raw) ||
      ["001", "044", "089", "099"].includes(code)) return "pending";
  if (code === "000") return "pending";
  return "unknown";
}
function safeResult(payload: VtpassPayload, requestId: string): ProviderResult {
  return Object.freeze({
    requestId,
    status: normalizeStatus(payload),
    providerCode: String(payload?.code ?? ""),
    description: String(payload?.response_description ?? "VTpass returned no description."),
    providerTransactionId: payload?.content?.transactions?.transactionId
      ? String(payload.content.transactions.transactionId) : null,
    productName: payload?.content?.transactions?.product_name
      ? String(payload.content.transactions.product_name) : null,
  });
}

export function createVtpassAdapter(options: AdapterOptions = {}) {
  const fetcher = options.fetcher ?? fetch;
  const environment = options.environment ?? (readEnv("VTPASS_ENVIRONMENT") || "sandbox");
  const baseUrl = options.baseUrl ?? (readEnv("VTPASS_BASE_URL") || (environment === "live" ? LIVE_BASE_URL : SANDBOX_BASE_URL));
  const apiKey = options.apiKey ?? readEnv("VTPASS_API_KEY");
  const publicKey = options.publicKey ?? readEnv("VTPASS_PUBLIC_KEY");
  const secretKey = options.secretKey ?? readEnv("VTPASS_SECRET_KEY");
  const timeoutMs = options.timeoutMs ?? 15000;

  if (environment !== "sandbox" && environment !== "live") {
    throw new Error("VTPASS_ENVIRONMENT must be sandbox or live.");
  }
  const expectedBaseUrl = environment === "live" ? LIVE_BASE_URL : SANDBOX_BASE_URL;
  if (baseUrl !== expectedBaseUrl) {
    throw new Error("VTpass base URL does not match the selected, allow-listed environment.");
  }

  async function call(path: string, method: "GET" | "POST", body?: Record<string, unknown>): Promise<VtpassPayload> {
    const headers: Record<string, string> = { Accept: "application/json" };
    headers["api-key"] = required(apiKey, "VTpass API key");
    if (method === "GET") headers["public-key"] = required(publicKey, "VTpass public key");
    else {
      headers["secret-key"] = required(secretKey, "VTpass secret key");
      headers["Content-Type"] = "application/json";
    }

    let response: Response;
    try {
      response = await fetcher(baseUrl + path, {
        method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new VtpassRequestError(
        "VTpass could not be reached. Check the original transaction before trying again.",
        "VTPASS_OUTCOME_UNKNOWN",
      );
    }

    let payload: VtpassPayload;
    try { payload = await response.json() as VtpassPayload; } catch {
      throw new VtpassRequestError(
        "VTpass returned an unreadable response. Re-query the transaction before retrying.",
        "VTPASS_INVALID_RESPONSE",
      );
    }
    if (!response.ok || !payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new VtpassRequestError(
        "VTpass rejected the request or returned an invalid response.",
        "VTPASS_HTTP_ERROR",
      );
    }
    return payload;
  }

  function networkCode(value: string): NetworkCode {
    const key = String(value ?? "").toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(NETWORKS, key)) {
      throw new TypeError("Choose a supported Nigerian network.");
    }
    return key as NetworkCode;
  }

  return Object.freeze({
    async getDataBundles(network: string): Promise<Bundle[]> {
      const serviceID = NETWORKS[networkCode(network)].data;
      const payload = await call("/service-variations?serviceID=" + encodeURIComponent(serviceID), "GET");
      const variations = payload?.content?.variations ?? payload?.content?.varations;
      if (String(payload?.response_description) !== "000" || !Array.isArray(variations)) {
        throw new Error("VTpass did not return a valid data bundle catalogue.");
      }
      return variations.map((item: VtpassPayload) => ({
        code: String(item.variation_code ?? ""),
        name: String(item.name ?? ""),
        amountNaira: Number(item.variation_amount),
        fixedPrice: String(item.fixedPrice ?? "").toLowerCase() === "yes",
      })).filter((item: Bundle) => /^[A-Za-z0-9_-]{2,80}$/.test(item.code) &&
        item.name && Number.isFinite(item.amountNaira) && item.amountNaira > 0);
    },

    async buyAirtime(input: PurchaseInput): Promise<ProviderResult> {
      const serviceID = NETWORKS[networkCode(input.network)].airtime;
      const phone = normalizePhone(input.phone);
      const amount = Number(input.amount);
      if (!Number.isSafeInteger(amount) || amount < 50 || amount > 500000) {
        throw new TypeError("Airtime amount must be between ₦50 and ₦500,000.");
      }
      const requestId = assertRequestId(input.requestId ?? createVtpassRequestId());
      let payload: VtpassPayload;
      try {
        payload = await call("/pay", "POST", { request_id: requestId, serviceID, amount, phone });
      } catch (error) {
        if (error instanceof VtpassRequestError) error.requestId = requestId;
        throw error;
      }
      return safeResult(payload, requestId);
    },

    async buyData(input: PurchaseInput): Promise<ProviderResult> {
      const serviceID = NETWORKS[networkCode(input.network)].data;
      const phone = normalizePhone(input.phone);
      const variationCode = String(input.variationCode ?? "").trim();
      if (!/^[A-Za-z0-9_-]{2,80}$/.test(variationCode)) throw new TypeError("Choose a valid data bundle.");
      const amount = Number(input.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
        throw new TypeError("A valid data bundle amount is required.");
      }
      const requestId = assertRequestId(input.requestId ?? createVtpassRequestId());
      let payload: VtpassPayload;
      try {
        payload = await call("/pay", "POST", {
          request_id: requestId, serviceID, billersCode: phone,
          variation_code: variationCode, amount, phone,
        });
      } catch (error) {
        if (error instanceof VtpassRequestError) error.requestId = requestId;
        throw error;
      }
      return safeResult(payload, requestId);
    },

    async requery(requestId: string): Promise<ProviderResult> {
      const id = assertRequestId(requestId);
      const payload = await call("/requery", "POST", { request_id: id });
      return safeResult(payload, id);
    },
  });
}

export const VTPASS_SANDBOX_BASE_URL = SANDBOX_BASE_URL;
export const VTPASS_LIVE_BASE_URL = LIVE_BASE_URL;
