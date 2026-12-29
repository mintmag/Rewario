import { createVtuPurchaseIntentHash } from "./transaction-spend.ts";

const intent = {
  serviceType: "airtime" as const,
  network: "mtn" as const,
  recipient: "+2348012345678",
  amountMinor: 100000,
};

Deno.test("transaction spend fingerprint is stable for the same exact user and intent", async () => {
  const first = await createVtuPurchaseIntentHash("user-a", intent);
  const second = await createVtuPurchaseIntentHash("user-a", intent);
  if (first !== second || !/^[a-f0-9]{64}$/.test(first)) {
    throw new Error("The canonical purchase fingerprint is not stable SHA-256.");
  }
});

Deno.test("transaction spend fingerprint binds the user, amount, recipient, network and service", async () => {
  const original = await createVtuPurchaseIntentHash("user-a", intent);
  const changes = await Promise.all([
    createVtuPurchaseIntentHash("user-b", intent),
    createVtuPurchaseIntentHash("user-a", { ...intent, amountMinor: 100100 }),
    createVtuPurchaseIntentHash("user-a", { ...intent, recipient: "+2348098765432" }),
    createVtuPurchaseIntentHash("user-a", { ...intent, network: "airtel" }),
    createVtuPurchaseIntentHash("user-a", { ...intent, serviceType: "data", productCode: "DATA_1" }),
  ]);
  if (changes.some((value) => value === original)) {
    throw new Error("A materially different purchase reused the original authorisation fingerprint.");
  }
});
