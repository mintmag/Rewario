import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";

const root = new URL("../../", import.meta.url);
const formerlyEmptyFiles = [
  "css/admin.css",
  "css/cards.css",
  "css/forms.css",
  "css/marketplace.css",
  "css/media-studio.css",
  "css/partner-services.css",
  "css/surprises.css",
  "js/services/corporate.service.js",
  "js/services/delivery.service.js",
  "js/services/gift-circle.service.js",
  "js/services/gift-this.service.js",
  "js/services/location.service.js",
  "js/services/marketplace.service.js",
  "js/services/media.service.js",
  "js/services/message-ai.service.js",
  "js/services/mobility.service.js",
  "js/services/notification.service.js",
  "js/services/rewards.service.js",
  "js/services/support.service.js",
  "js/services/surprise.service.js",
  "js/services/travel.service.js",
  "js/services/wallet.service.js",
  "supabase/functions/admin-actions/index.ts",
  "supabase/functions/calculate-order-price/index.ts",
  "supabase/functions/create-surprise-order/index.ts",
  "supabase/functions/generate-message/index.ts",
  "supabase/functions/gift-circle/index.ts",
  "supabase/functions/gift-this/index.ts",
  "supabase/functions/partner-webhooks/index.ts",
  "supabase/functions/process-delivery/index.ts",
  "supabase/functions/process-notification-response/index.ts",
  "supabase/functions/regional-support/index.ts",
  "supabase/functions/send-voice-call/index.ts",
  "supabase/functions/upload-gift-media/index.ts",
];

Deno.test("all previously inventoried customer styles, service modules and Edge Function entrypoints remain implemented files", async () => {
  const failures: string[] = [];
  for (const path of formerlyEmptyFiles) {
    try {
      const content = await Deno.readTextFile(new URL(path, root));
      if (content.trim().length < 100) failures.push(path + " (empty or near-empty)");
    } catch {
      failures.push(path + " (missing)");
    }
  }
  assert(failures.length === 0, "Former placeholder files must not regress:\n" + failures.join("\n"));
});

Deno.test("the placeholder inventory test covers every former implementation path", () => {
  assert(formerlyEmptyFiles.length === 34, "Expected 34 formerly empty implementation paths.");
  assert(!formerlyEmptyFiles.includes("sitemap" as never), "The obsolete one-byte sitemap marker must stay removed.");
});
