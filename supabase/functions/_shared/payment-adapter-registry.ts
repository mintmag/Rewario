/**
 * Server-side registry of executable Rewario payment adapters.
 *
 * Database provider records are configuration, not executable code. A new
 * gateway becomes usable only after its reviewed adapter is implemented,
 * registered here, and its webhook/verification contract is tested.
 */
const ADAPTERS = new Set(["paystack", "flutterwave"]);
export function isPaymentAdapterRegistered(providerCode: string): boolean {
  return ADAPTERS.has(providerCode);
}
export function listRegisteredPaymentAdapters(): string[] {
  return [...ADAPTERS];
}
