/** Rewario transaction PIN cryptographic helpers. */
export const TRANSACTION_PIN_ITERATIONS = 310000;

export function isValidTransactionPin(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) return false;
  if (/^(\d)\1{5}$/.test(value)) return false;
  if (value === "123456" || value === "654321" || value === "012345" || value === "543210") return false;
  return true;
}

export function decodeVerifiedJwtClaims(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = atob(padded);
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

export function hasRecentAuthentication(token: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const claims = decodeVerifiedJwtClaims(token);
  const authTime = claims?.auth_time;
  return typeof authTime === "number" &&
    Number.isSafeInteger(authTime) &&
    authTime <= nowSeconds + 30 &&
    nowSeconds - authTime <= 300;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error("Invalid PIN credential.");
  const output = new Uint8Array(value.length / 2);
  for (let index = 0; index < output.length; index++) {
    output[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return output;
}

export async function deriveTransactionPinHash(pin: string, saltHex: string, pepper: string, iterations = TRANSACTION_PIN_ITERATIONS): Promise<string> {
  if (!isValidTransactionPin(pin)) throw new Error("Choose a valid six-digit transaction PIN.");
  if (typeof pepper !== "string" || pepper.length < 32) throw new Error("Transaction PIN security is not configured.");
  if (!Number.isSafeInteger(iterations) || iterations < 200000 || iterations > 600000) throw new Error("Invalid PIN hashing parameters.");
  const salt = fromHex(saltHex);
  if (salt.length !== 16) throw new Error("Invalid PIN salt.");
  const saltBuffer = new Uint8Array(salt).buffer;
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${pepper}:${pin}`),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBuffer, iterations },
    material,
    256,
  );
  return hex(new Uint8Array(bits));
}

export function constantTimeHexEqual(first: string, second: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(first) || !/^[a-f0-9]{64}$/i.test(second)) return false;
  let difference = 0;
  for (let index = 0; index < 64; index++) {
    difference |= first.charCodeAt(index) ^ second.charCodeAt(index);
  }
  return difference === 0;
}
