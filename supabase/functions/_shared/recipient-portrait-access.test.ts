import {
  clampPortraitSignedUrlTtl,
  isPortraitAssetEligible,
  isPortraitContextEligible,
} from "./recipient-portrait-access.ts";

Deno.test("portrait preview and production access are bound to their correct context", () => {
  if (!isPortraitContextEligible("digital_card_preview", { contextType: "digital_gift", giftStatus: "draft" })) throw new Error("Draft digital preview should be eligible.");
  if (isPortraitContextEligible("digital_card_preview", { contextType: "physical_surprise", orderStatus: "draft", paymentStatus: "unpaid", includesPhysicalCard: true })) throw new Error("Digital purpose must reject physical context.");
  if (!isPortraitContextEligible("physical_card_preview", { contextType: "physical_surprise", orderStatus: "draft", paymentStatus: "unpaid", includesPhysicalCard: true })) throw new Error("Unpaid physical draft preview should be eligible.");
  if (isPortraitContextEligible("physical_print_proof", { contextType: "physical_surprise", orderStatus: "draft", paymentStatus: "unpaid", includesPhysicalCard: true })) throw new Error("Print proof must require paid order.");
  if (!isPortraitContextEligible("physical_print_proof", { contextType: "physical_surprise", orderStatus: "card_design_approved", paymentStatus: "paid", includesPhysicalCard: true })) throw new Error("Paid approved card should be eligible for print proof.");
  if (isPortraitContextEligible("digital_card_render", { contextType: "digital_gift", giftStatus: "cancelled" })) throw new Error("Cancelled digital gift must be blocked.");
});

Deno.test("portrait access fails closed unless sanitised, approved, ready and private", () => {
  const valid = {
    purpose: "recipient_portrait", processingStatus: "ready", moderationStatus: "approved",
    privacyStatus: "private", mimeType: "image/webp", storageBucket: "private-portraits",
    storagePath: "portraits-sanitized/u/g/m.webp", sanitisationState: "complete",
  };
  if (!isPortraitAssetEligible(valid, "private-portraits")) throw new Error("Approved private derivative should be eligible.");
  for (const patch of [
    { moderationStatus: "pending" }, { moderationStatus: "rejected" },
    { processingStatus: "processing" }, { privacyStatus: "restricted" },
    { mimeType: "image/jpeg" }, { sanitisationState: "queued" },
    { storagePath: "https://example.invalid/photo.webp" },
  ]) {
    if (isPortraitAssetEligible({ ...valid, ...patch }, "private-portraits")) {
      throw new Error("Ineligible portrait state was accepted: " + JSON.stringify(patch));
    }
  }
});

Deno.test("portrait signed URL TTL is bounded to at most 60 seconds", () => {
  if (clampPortraitSignedUrlTtl(600) !== 60 || clampPortraitSignedUrlTtl(30) !== 30 ||
      clampPortraitSignedUrlTtl(1) !== 15 || clampPortraitSignedUrlTtl("60") !== 60) {
    throw new Error("Portrait signed URL TTL clamp is incorrect.");
  }
});
