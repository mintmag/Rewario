export function createIdempotencyKey(prefix = "rewario") {
  if (typeof prefix !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(prefix)) {
    throw new TypeError("Invalid idempotency key prefix.");
  }
  if (!globalThis.crypto?.randomUUID) throw new Error("Secure request identifiers are unavailable in this browser.");
  return prefix + "-" + globalThis.crypto.randomUUID();
}

export function isSafeCheckoutUrl(value, provider) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    if (provider === "paystack") {
      return url.hostname === "checkout.paystack.com" && url.pathname.length > 1;
    }
    if (provider === "flutterwave") {
      return url.hostname === "checkout.flutterwave.com" &&
        url.pathname.startsWith("/v3/hosted/pay/") &&
        url.pathname.length > "/v3/hosted/pay/".length;
    }
    return false;
  } catch { return false; }
}
