/**
 * Rewario — explicit Nigerian collection-provider routing policy.
 *
 * Paystack is the primary provider. Flutterwave is an opt-in, non-primary
 * backup route. This module never performs automatic failover.
 */

export type GiftPaymentProvider = "paystack" | "flutterwave";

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

export function resolveRequestedGiftPaymentProvider(
  value: unknown,
): GiftPaymentProvider {
  if (value === undefined || value === null) return "paystack";
  if (value === "paystack" || value === "flutterwave") return value;
  throw new Error("Select a supported payment provider.");
}

export function assertGiftPaymentProviderRoute(
  providerCode: GiftPaymentProvider,
  provider: ProviderRegistryState,
  route: ProviderRouteState,
): void {
  if (
    provider.provider_code !== providerCode ||
    !provider.is_active ||
    provider.maintenance_mode ||
    !provider.supports_collections
  ) {
    throw new Error("The selected payment provider is unavailable.");
  }

  if (!route.is_enabled || route.maintenance_mode) {
    throw new Error("The selected payment route is disabled or under maintenance.");
  }

  if (providerCode === "paystack" && !route.is_primary) {
    throw new Error("Paystack must use the configured primary collection route.");
  }

  if (providerCode === "flutterwave" && route.is_primary) {
    throw new Error("Flutterwave must remain a separately selected backup route.");
  }
}

export function assertExistingGiftPaymentProvider(
  existingProviderCode: string,
  requestedProvider: GiftPaymentProvider | null,
): asserts existingProviderCode is GiftPaymentProvider {
  if (
    existingProviderCode !== "paystack" &&
    existingProviderCode !== "flutterwave"
  ) {
    throw new Error("This gift payment is assigned to an unsupported provider.");
  }

  if (requestedProvider && requestedProvider !== existingProviderCode) {
    throw new Error(
      "This gift already has a payment with a different provider. Continue with its original provider.",
    );
  }
}
