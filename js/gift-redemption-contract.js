/** Pure recipient gift-redemption formatting and retry-safety helpers. */

export function formatMinor(value, currency = "NGN", exponent = 2) {
  let amount;
  try { amount = BigInt(String(value)); } catch { return "Value unavailable"; }
  if (amount < 0n || !Number.isInteger(exponent) || exponent < 0 || exponent > 4) return "Value unavailable";
  const divisor = 10n ** BigInt(exponent);
  const whole = amount / divisor;
  const fraction = exponent ? (amount % divisor).toString().padStart(exponent, "0") : "";
  const major = whole.toLocaleString("en-NG") + (fraction ? "." + fraction : "");
  return currency === "NGN" ? "₦" + major : currency + " " + major;
}

export function parseMajorToMinor(value, exponent) {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4) {
    throw new Error("The gift currency configuration is invalid.");
  }
  const text = String(value || "").trim();
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  if (!match) throw new Error("Enter a valid amount.");
  const fraction = match[2] || "";
  if (fraction.length > exponent) throw new Error("Enter no more than " + exponent + " decimal places.");
  const factor = 10n ** BigInt(exponent);
  const minor = BigInt(match[1]) * factor + BigInt((fraction + "0".repeat(exponent)).slice(0, exponent) || "0");
  if (minor <= 0n) throw new Error("The redemption amount must be greater than zero.");
  return minor.toString();
}

export async function createOrderFingerprint({ giftReference, optionCode, amountMinor, details }) {
  const normalizedDetails = {};
  for (const key of ["phone_number", "network", "offer_reference"]) {
    if (typeof details?.[key] === "string" && details[key].trim()) {
      normalizedDetails[key] = details[key].trim();
    }
  }
  const canonical = JSON.stringify({
    gift_reference: String(giftReference || "").trim().toUpperCase(),
    option_code: String(optionCode || "").trim(),
    amount_minor: String(amountMinor || ""),
    details: normalizedDetails,
  });
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const fallbackOrderKeys = new Map();

export function getOrCreateOrderIdempotencyKey(storage, giftReference, fingerprint, createId = () => globalThis.crypto.randomUUID()) {
  const storageKey = "rewario.redemption-order.v1:" + String(giftReference || "").trim().toUpperCase();
  const validKey = (value) => typeof value === "string" && /^rw-redemption-[0-9a-f-]{36}$/i.test(value);
  let saved = null;
  try { saved = JSON.parse(storage?.getItem(storageKey) || "null"); } catch { /* Storage is optional. */ }
  const candidate = saved ?? fallbackOrderKeys.get(storageKey);
  if (candidate && candidate.fingerprint === fingerprint && validKey(candidate.idempotency_key)) {
    fallbackOrderKeys.set(storageKey, candidate);
    return candidate.idempotency_key;
  }

  const record = { fingerprint, idempotency_key: "rw-redemption-" + createId() };
  fallbackOrderKeys.set(storageKey, record);
  try { storage?.setItem(storageKey, JSON.stringify(record)); } catch { /* In-memory retry protection remains available. */ }
  return record.idempotency_key;
}

export function clearOrderIdempotencyKey(storage, giftReference) {
  const storageKey = "rewario.redemption-order.v1:" + String(giftReference || "").trim().toUpperCase();
  fallbackOrderKeys.delete(storageKey);
  try { storage?.removeItem(storageKey); } catch { /* Storage is optional. */ }
}
