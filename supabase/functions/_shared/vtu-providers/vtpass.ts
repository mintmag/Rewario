/**
 * Rewario VTpass adapter — server-side only.
 *
 * Sandbox is the only supported environment in this integration stage.
 * Never import this module into browser code. Do not retry a purchase after
 * a timeout: re-query its original request_id first.
 */
const SANDBOX_BASE_URL = "https://sandbox.vtpass.com/api";
const LIVE_BASE_URL = "https://vtpass.com/api";
const NETWORKS = Object.freeze({
  mtn: { airtime: "mtn", data: "mtn-data" },
  airtel: { airtime: "airtel", data: "airtel-data" },
  glo: { airtime: "glo", data: "glo-data" },
  "9mobile": { airtime: "etisalat", data: "etisalat-data" },
});

function readEnv(name) {
  try { return Deno.env.get(name)?.trim() ?? ""; } catch { return ""; }
}

function required(value, label) {
  if (!value) throw new Error(label + " is not configured.");
  return value;
}

function normalizePhone(value) {
  const digits = String(value ?? "").replace(/[\\s()-]/g, "");
  const normalized = digits.startsWith("+234") ? "0" + digits.slice(4) : digits;
  if (!/^0[789][01]\\d{8}$/.test(normalized)) {
    throw new TypeError("Enter a valid Nigerian mobile number.");
  }
  return normalized;
}

function assertRequestId(value) {
  if (typeof value !== "string" || !/^\\d{12}[A-Za-z0-9_-]{0,80}$/.test(value)) {
    throw new TypeError("A valid VTpass request reference is required.");
  }
  return value;
}

/** VTpass requires YYYYMMDDHHmm in Africa/Lagos followed by unique characters. */
export function createVtpassRequestId(now = new Date(), suffix = crypto.randomUUID().replaceAll("-", "")) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const part = (type) => parts.find((item) => item.type === type)?.value ?? "";
  const prefix = part("year") + part("month") + part("day") + part("hour") + part("minute");
  const id = prefix + String(suffix).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
  return assertRequestId(id);
}

function normalizeStatus(payload) {
  const code = String(payload?.code ?? "");
  const raw = String(payload?.content?.transactions?.status ?? "").toLowerCase();
  if (["delivered", "successful", "success"].includes(raw) && code === "000") return "success";
  if (["failed", "reversed", "refunded"].includes(raw) || ["016", "040"].includes(code)) return "failed";
  if (["pending", "processing", "initiated", "in progress"].includes(raw) ||
      ["001", "044", "089"].includes(code)) return "pending";
  if (code === "000") return "pending";
  return "unknown";
}

function safeResult(payload, requestId) {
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

export function createVtpassAdapter(options = {}) {
  const fetcher = options.fetcher ?? fetch;
  const environment = options.environment ?? (readEnv("VTPASS_ENVIRONMENT") || "sandbox");
  const baseUrl = options.baseUrl ?? (environment === "sandbox" ? SANDBOX_BASE_URL : "");
  const apiKey = options.apiKey ?? readEnv("VTPASS_API_KEY");
  const publicKey = options.publicKey ?? readEnv("VTPASS_PUBLIC_KEY");
  const secretKey = options.secretKey ?? readEnv("VTPASS_SECRET_KEY");
  const timeoutMs = options.timeoutMs ?? 15000;

  if (environment !== "sandbox") {
    throw new Error("VTpass live environment is not enabled in this Rewario release.");
  }
  if (baseUrl !== SANDBOX_BASE_URL) throw new Error("VTpass sandbox URL is not allow-listed.");

  async function call(path, method, body) {
    const headers = { Accept: "application/json" };
    headers["api-key"] = required(apiKey, "VTpass API key");
    if (method === "GET") headers["public-key"] = required(publicKey, "VTpass public key");
    else {
      headers["secret-key"] = required(secretKey, "VTpass secret key");
      headers["Content-Type"] = "application/json";
    }

    let response;
    try {
      response = await fetcher(baseUrl + path, {
        method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      const error = new Error("VTpass could not be reached. Check the original transaction before trying again.");
      error.code = "VTPASS_OUTCOME_UNKNOWN";
      error.outcome = "unknown";
      throw error;
    }

    let payload;
    try { payload = await response.json(); } catch {
      const error = new Error("VTpass returned an unreadable response. Re-query the transaction before retrying.");
      error.code = "VTPASS_INVALID_RESPONSE";
      error.outcome = "unknown";
      throw error;
    }
    if (!response.ok || !payload || typeof payload !== "object") {
      const error = new Error("VTpass rejected the request or returned an invalid response.");
      error.code = "VTPASS_HTTP_ERROR";
      error.outcome = "unknown";
      throw error;
    }
    return payload;
  }

  return Object.freeze({
    async getDataBundles(network) {
      const key = String(network ?? "").toLowerCase();
      const serviceID = NETWORKS[key]?.data;
      if (!serviceID) throw new TypeError("Choose a supported Nigerian network.");
      const payload = await call("/service-variations?serviceID=" + encodeURIComponent(serviceID), "GET");
      const variations = payload?.content?.variations ?? payload?.content?.varations;
      if (String(payload?.response_description) !== "000" || !Array.isArray(variations)) {
        throw new Error("VTpass did not return a valid data bundle catalogue.");
      }
      return variations.map((item) => ({
        code: String(item.variation_code ?? ""),
        name: String(item.name ?? ""),
        amountNaira: Number(item.variation_amount),
        fixedPrice: String(item.fixedPrice ?? "").toLowerCase() === "yes",
      })).filter((item) => /^[A-Za-z0-9_-]{2,80}$/.test(item.code) &&
        item.name && Number.isFinite(item.amountNaira) && item.amountNaira > 0);
    },

    async buyAirtime(input) {
      const network = String(input?.network ?? "").toLowerCase();
      const serviceID = NETWORKS[network]?.airtime;
      if (!serviceID) throw new TypeError("Choose a supported Nigerian network.");
      const phone = normalizePhone(input.phone);
      const amount = Number(input.amount);
      if (!Number.isSafeInteger(amount) || amount < 50 || amount > 500000) {
        throw new TypeError("Airtime amount must be between ₦50 and ₦500,000.");
      }
      const requestId = assertRequestId(input.requestId ?? createVtpassRequestId());
      let payload;
      try {
        payload = await call("/pay", "POST", {
          request_id: requestId, serviceID, amount, phone,
        });
      } catch (error) {
        error.requestId = requestId;
        throw error;
      }
      return safeResult(payload, requestId);
    },

    async buyData(input) {
      const network = String(input?.network ?? "").toLowerCase();
      const serviceID = NETWORKS[network]?.data;
      if (!serviceID) throw new TypeError("Choose a supported Nigerian network.");
      const phone = normalizePhone(input.phone);
      const variationCode = String(input.variationCode ?? "").trim();
      if (!/^[A-Za-z0-9_-]{2,80}$/.test(variationCode)) {
        throw new TypeError("Choose a valid data bundle.");
      }
      const amount = Number(input.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
        throw new TypeError("A valid data bundle amount is required.");
      }
      const requestId = assertRequestId(input.requestId ?? createVtpassRequestId());
      let payload;
      try {
        payload = await call("/pay", "POST", {
          request_id: requestId, serviceID, billersCode: phone,
          variation_code: variationCode, amount, phone,
        });
      } catch (error) {
        error.requestId = requestId;
        throw error;
      }
      return safeResult(payload, requestId);
    },

    async requery(requestId) {
      const id = assertRequestId(requestId);
      const payload = await call("/requery", "POST", { request_id: id });
      return safeResult(payload, id);
    },
  });
}

export const VTPASS_SANDBOX_BASE_URL = SANDBOX_BASE_URL;
