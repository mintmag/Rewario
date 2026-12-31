import { assert, assertEquals, assertRejects, assertNotEquals } from "jsr:@std/assert@1";
import {
  assertGiftCredentialSecrets,
  createGiftCredentialBundle,
  hashGiftCredential,
  hashMerchantGiftCollectionPass,
  decryptGiftCredentialPayload,
  type GiftCredentialSecrets,
} from "./gift-credentials.ts";

const keyBytes = Uint8Array.from({ length: 32 }, (_, index) => index);
const secrets: GiftCredentialSecrets = {
  hashPepper: "rewario-test-only-hash-pepper-32-bytes-minimum",
  encryptionKeyBase64: btoa(Array.from(keyBytes, (byte) => String.fromCharCode(byte)).join("")),
  encryptionKeyVersion: "test-v1",
};
const giftId = "40000000-0000-4000-8000-000000000011";
const giftReference = "RWABCDEF0123456789ABCDEF012345";

Deno.test("gift activation generates separate human-enterable credentials and keyed hashes", async () => {
  const bundle = await createGiftCredentialBundle(giftId, giftReference, secrets);
  assert(/^\d{8}$/.test(bundle.revealPin));
  assert(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{20}$/.test(bundle.redemptionSecret));
  assert(/^[a-f0-9]{64}$/.test(bundle.revealPinHash));
  assert(/^[a-f0-9]{64}$/.test(bundle.redemptionSecretHash));
  assertNotEquals(bundle.revealPinHash, bundle.redemptionSecretHash);
  assertNotEquals(bundle.revealPin, bundle.redemptionSecret);
  assert(bundle.payloadCiphertext.length > 24);
  assert(/^[a-f0-9]{24}$/.test(bundle.payloadNonce));
  assertEquals(bundle.encryptionKeyVersion, "test-v1");
});

Deno.test("AES-GCM outbox payload decrypts only with matching gift context and key", async () => {
  const bundle = await createGiftCredentialBundle(giftId, giftReference, secrets);
  const payload = await decryptGiftCredentialPayload(
    giftId,
    bundle.payloadCiphertext,
    bundle.payloadNonce,
    secrets,
  );
  assertEquals(payload.gift_id, giftId);
  assertEquals(payload.gift_reference, giftReference);
  assertEquals(payload.reveal_pin, bundle.revealPin);
  assertEquals(payload.redemption_secret, bundle.redemptionSecret);
  await assertRejects(() => decryptGiftCredentialPayload(
    "40000000-0000-4000-8000-000000000012",
    bundle.payloadCiphertext,
    bundle.payloadNonce,
    secrets,
  ));
  await assertRejects(() => decryptGiftCredentialPayload(
    giftId,
    bundle.payloadCiphertext.slice(0, -4) + "AAAA",
    bundle.payloadNonce,
    secrets,
  ));
});

Deno.test("gift credential generation rejects weak or malformed encryption secrets", async () => {
  await assertRejects(() => createGiftCredentialBundle(giftId, giftReference, {
    ...secrets,
    hashPepper: "short",
  }));
  await assertRejects(() => createGiftCredentialBundle(giftId, giftReference, {
    ...secrets,
    encryptionKeyBase64: "not-base64",
  }));
  await assertRejects(() => createGiftCredentialBundle(giftId, giftReference, {
    ...secrets,
    encryptionKeyBase64: btoa("too-short"),
  }));
  await assertRejects(() => createGiftCredentialBundle(giftId, giftReference, {
    ...secrets,
    encryptionKeyVersion: "bad version",
  }));
});

Deno.test("gift credential generation rejects malformed gift identifiers", async () => {
  await assertRejects(() => createGiftCredentialBundle("not-a-uuid", giftReference, secrets));
  await assertRejects(() => createGiftCredentialBundle(giftId, "not-a-reference", secrets));
});

Deno.test("gift credential HMACs are purpose-bound and deterministic", async () => {
  const revealHash = await hashGiftCredential(giftId, "reveal", "00123456", secrets.hashPepper);
  const redemptionHash = await hashGiftCredential(giftId, "redemption", "00123456", secrets.hashPepper);
  const replayHash = await hashGiftCredential(giftId, "reveal", "00123456", secrets.hashPepper);
  assertEquals(revealHash, replayHash);
  assertNotEquals(revealHash, redemptionHash);
  await assertRejects(() => hashGiftCredential(giftId, "reveal", "00123456", "short"));
});

Deno.test("gift payment preflight validates all activation secrets without issuing credentials", () => {
  assertGiftCredentialSecrets(secrets);
  for (const invalid of [
    { ...secrets, hashPepper: "short" },
    { ...secrets, encryptionKeyBase64: "not-base64" },
    { ...secrets, encryptionKeyBase64: btoa("short") },
    { ...secrets, encryptionKeyVersion: "invalid version" },
  ]) {
    let rejected = false;
    try {
      assertGiftCredentialSecrets(invalid);
    } catch {
      rejected = true;
    }
    assert(rejected);
  }
});


Deno.test("merchant collection passes are order-bound and reject malformed codes", async () => {
  const orderA = "40000000-0000-4000-8000-000000000021";
  const orderB = "40000000-0000-4000-8000-000000000022";
  const hashA = await hashMerchantGiftCollectionPass(giftId, orderA, "12345678", secrets.hashPepper);
  const replayA = await hashMerchantGiftCollectionPass(giftId, orderA, "12345678", secrets.hashPepper);
  const hashB = await hashMerchantGiftCollectionPass(giftId, orderB, "12345678", secrets.hashPepper);
  assertEquals(hashA, replayA);
  assertNotEquals(hashA, hashB);
  await assertRejects(() => hashMerchantGiftCollectionPass(giftId, orderA, "1234", secrets.hashPepper));
  await assertRejects(() => hashMerchantGiftCollectionPass(giftId, orderA, "12345678", "short"));
});
