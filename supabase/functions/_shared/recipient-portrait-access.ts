/**
 * Rewario — recipient portrait render-access policy.
 *
 * This module contains pure eligibility rules shared by the internal
 * renderer/print-proof access endpoint and regression tests.
 */
export type PortraitRenderPurpose =
  | "digital_card_preview"
  | "digital_card_render"
  | "physical_card_preview"
  | "physical_print_proof";

export interface PortraitContextState {
  contextType: "digital_gift" | "physical_surprise";
  orderStatus?: string;
  paymentStatus?: string;
  giftStatus?: string;
  includesPhysicalCard?: boolean;
}

export interface PortraitAssetState {
  purpose: string;
  processingStatus: string;
  moderationStatus: string;
  privacyStatus: string;
  mimeType: string;
  storageBucket: string;
  storagePath: string;
  sanitisationState?: string;
}

export function isPortraitPurposeCompatible(
  purpose: PortraitRenderPurpose,
  contextType: PortraitContextState["contextType"],
): boolean {
  return (purpose.startsWith("digital_") && contextType === "digital_gift") ||
    (purpose.startsWith("physical_") && contextType === "physical_surprise");
}

export function isPortraitContextEligible(
  purpose: PortraitRenderPurpose,
  state: PortraitContextState,
): boolean {
  if (!isPortraitPurposeCompatible(purpose, state.contextType)) return false;
  if (state.contextType === "digital_gift") {
    const status = state.giftStatus ?? "";
    if (purpose === "digital_card_preview") return status === "draft";
    return purpose === "digital_card_render" &&
      ["paid", "activated", "delivered", "scheduled", "opened", "partially_redeemed", "redeemed"].includes(status);
  }
  if (state.includesPhysicalCard !== true) return false;
  const status = state.orderStatus ?? "";
  if (purpose === "physical_card_preview") {
    return status === "draft" && state.paymentStatus === "unpaid";
  }
  return purpose === "physical_print_proof" &&
    state.paymentStatus === "paid" &&
    ["paid", "stock_confirmed", "procurement_required", "procurement", "card_design_approved", "printing", "packaging", "ready_for_dispatch", "dispatched", "delivered"].includes(status);
}

export function isPortraitAssetEligible(
  asset: PortraitAssetState,
  expectedBucket: string,
): boolean {
  return asset.purpose === "recipient_portrait" &&
    asset.processingStatus === "ready" &&
    asset.moderationStatus === "approved" &&
    asset.privacyStatus === "private" &&
    asset.mimeType === "image/webp" &&
    asset.storageBucket === expectedBucket &&
    asset.sanitisationState === "complete" &&
    typeof asset.storagePath === "string" &&
    asset.storagePath.length > 0 &&
    !/^https?:\/\//i.test(asset.storagePath);
}

export function clampPortraitSignedUrlTtl(requested: unknown): number {
  if (typeof requested !== "number" || !Number.isFinite(requested)) return 60;
  return Math.max(15, Math.min(60, Math.floor(requested)));
}
