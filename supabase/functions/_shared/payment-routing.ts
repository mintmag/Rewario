/**
 * Rewario — provider-neutral collection routing policy.
 *
 * The database chooses the primary route per country/currency/method.
 * Adding a gateway does not require changing this routing policy; the gateway
 * must separately be registered with a server-side adapter before checkout.
 */
export type GiftPaymentProviderCode = string;

export interface ProviderRegistryState {
  provider_code: string;
  is_active: boolean;
  maintenance_mode: boolean;
  supports_collections: boolean;
}
export interface ProviderRouteState {
  is_enabled: boolean;
  maintenance_mode: boolean;
  is_primary: boolean;
}
const PROVIDER_CODE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export function resolveRequestedGiftPaymentProvider(value: unknown): GiftPaymentProviderCode {
  if (typeof value !== "string" || !PROVIDER_CODE.test(value)) {
    throw new Error("Select a valid registered payment provider.");
  }
  return value;
}
export function assertGiftPaymentProviderRoute(
  providerCode: GiftPaymentProviderCode,
  provider: ProviderRegistryState,
  route: ProviderRouteState,
): void {
  if (provider.provider_code !== providerCode || !provider.is_active ||
      provider.maintenance_mode || !provider.supports_collections) {
    throw new Error("The selected payment provider is unavailable.");
  }
  if (!route.is_enabled || route.maintenance_mode) {
    throw new Error("The selected payment route is disabled or under maintenance.");
  }
}
export function assertExistingGiftPaymentProvider(
  existingProviderCode: string,
  requestedProvider: GiftPaymentProviderCode | null,
): asserts existingProviderCode is GiftPaymentProviderCode {
  if (!PROVIDER_CODE.test(existingProviderCode)) {
    throw new Error("This gift payment is assigned to an invalid provider.");
  }
  if (requestedProvider && requestedProvider !== existingProviderCode) {
    throw new Error("This gift already has a payment with a different provider. Continue with its original provider.");
  }
}
