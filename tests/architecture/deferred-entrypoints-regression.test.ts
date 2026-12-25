import { assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

const root = new URL("../../", import.meta.url);
async function source(path: string): Promise<string> {
  return await Deno.readTextFile(new URL(path, root));
}

Deno.test("empty legacy and future Edge Function entrypoints are explicit and fail closed", async () => {
  const shared = await source("supabase/functions/_shared/unavailable-endpoint.ts");
  assertStringIncludes(shared, "serviceUnavailableResponse");
  assertStringIncludes(shared, "featureCode");
  assertStringIncludes(shared, "serviceUnavailableResponse(options.message");
  const cases: Array<[string, string]> = [
    ["gift-circle", "GIFT_CIRCLE_DEFERRED"],
    ["gift-this", "GIFT_PRODUCT_RESTRICTION_NOT_AVAILABLE"],
    ["partner-webhooks", "PARTNER_WEBHOOK_NOT_CONFIGURED"],
    ["process-delivery", "DELIVERY_WORKER_NOT_CONFIGURED"],
    ["process-notification-response", "NOTIFICATION_RESPONSE_NOT_CONFIGURED"],
    ["send-voice-call", "VOICE_CALL_PROVIDER_NOT_CONFIGURED"],
  ];
  for (const [name, code] of cases) {
    const entry = await source(`supabase/functions/${name}/index.ts`);
    assertStringIncludes(entry, "createUnavailableEndpoint");
    assertStringIncludes(entry, code);
    if (/Deno\.serve\(.*successResponse/s.test(entry)) {
      throw new Error(`${name} must not report a disabled operation as successful.`);
    }
  }
  const admin = await source("supabase/functions/admin-actions/index.ts");
  assertStringIncludes(admin, "ADMIN_ACTION_ROUTE_RETIRED");
  assertStringIncludes(admin, "notFoundResponse");
});
