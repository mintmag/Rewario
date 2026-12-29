import { sha256Hex } from "./security.ts";

export interface VtuPurchaseIntent {
  serviceType: "airtime" | "data";
  network: "mtn" | "airtel" | "glo" | "9mobile";
  recipient: string;
  amountMinor: number;
  productCode?: string;
}

export async function createVtuPurchaseIntentHash(userId: string, input: VtuPurchaseIntent): Promise<string> {
  const canonical = JSON.stringify({
    version: 1,
    user_id: userId,
    intent_type: "vtu_purchase",
    service_type: input.serviceType,
    network: input.network,
    recipient: input.recipient,
    amount_minor: input.amountMinor,
    product_code: input.productCode ?? null,
    currency: "NGN",
  });
  return await sha256Hex(canonical);
}
