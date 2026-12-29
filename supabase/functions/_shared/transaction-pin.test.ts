import {
  constantTimeHexEqual,
  deriveTransactionPinHash,
  hasRecentAuthentication,
  isValidTransactionPin,
} from "./transaction-pin.ts";

Deno.test("transaction PIN rejects weak repeated and sequential values", () => {
  for (const value of ["000000", "111111", "123456", "654321", "012345", "543210", "12345", "1234567", "abcdef"]) {
    if (isValidTransactionPin(value)) throw new Error(`Accepted weak PIN: ${value}`);
  }
  if (!isValidTransactionPin("482917")) throw new Error("Rejected a valid six-digit PIN.");
});

Deno.test("transaction PIN PBKDF2 hash is deterministic for the same salt and pepper", async () => {
  const salt = "00112233445566778899aabbccddeeff";
  const first = await deriveTransactionPinHash("482917", salt, "test-pepper-that-is-long-enough-for-tests");
  const second = await deriveTransactionPinHash("482917", salt, "test-pepper-that-is-long-enough-for-tests");
  if (!constantTimeHexEqual(first, second)) throw new Error("Identical credentials produced different hashes.");
});

Deno.test("transaction PIN hash changes with a different salt or pepper", async () => {
  const first = await deriveTransactionPinHash("482917", "00112233445566778899aabbccddeeff", "test-pepper-that-is-long-enough-for-tests");
  const otherSalt = await deriveTransactionPinHash("482917", "10112233445566778899aabbccddeeff", "test-pepper-that-is-long-enough-for-tests");
  const otherPepper = await deriveTransactionPinHash("482917", "00112233445566778899aabbccddeeff", "different-test-pepper-that-is-long-enough");
  if (constantTimeHexEqual(first, otherSalt) || constantTimeHexEqual(first, otherPepper)) {
    throw new Error("PIN hash did not change with salt or pepper.");
  }
});

Deno.test("transaction PIN hashing refuses a missing or weak pepper", async () => {
  let rejected = false;
  try {
    await deriveTransactionPinHash("482917", "00112233445566778899aabbccddeeff", "short");
  } catch { rejected = true; }
  if (!rejected) throw new Error("Weak pepper was accepted.");
});

Deno.test("recent authentication requires a recent auth_time claim", () => {
  const now = 1_800_000_000;
  const encode = (payload: Record<string, unknown>) => {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  };
  const token = (authTime: number) => `header.${encode({ auth_time: authTime })}.signature`;
  if (!hasRecentAuthentication(token(now - 120), now)) throw new Error("Recent authentication was rejected.");
  if (hasRecentAuthentication(token(now - 600), now)) throw new Error("Stale authentication was accepted.");
  if (hasRecentAuthentication("invalid", now)) throw new Error("Malformed token was accepted.");
});
