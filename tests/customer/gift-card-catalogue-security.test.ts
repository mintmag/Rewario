function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("digital card catalogue is authenticated, rate-limited and customer-safe", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/list-gift-card-catalogue/index.ts");
  assert(endpoint.includes("requireAuthenticatedUser"), "Card catalogue must require a verified customer session.");
  assert(endpoint.includes("requireRateLimit"), "Card catalogue must be rate-limited.");
  assert(endpoint.includes('.eq("publication_status", "published")'), "Draft and archived designs must never be customer-visible.");
  assert(endpoint.includes('.eq("is_active", true)'), "Paused designs must never be customer-visible.");
  assert(endpoint.includes('.eq("is_premium", false)'), "Premium designs must remain hidden until trusted price collection is connected.");
  assert(endpoint.includes('.contains("supported_contexts", ["digital_gift"])'), "Only digital-gift-compatible designs may be listed.");
  assert(endpoint.includes('.createSignedUrl('), "Private card previews must use signed URLs.");
  assert(endpoint.includes("preview_url:"), "The customer projection must expose a signed preview URL.");
  assert(!endpoint.includes("preview_storage_path: row.preview_storage_path"), "Private Storage paths must not be returned.");
  assert(!endpoint.includes("preview_bucket: row.preview_bucket"), "Private bucket names must not be returned.");
});

Deno.test("gift creation revalidates and snapshots the selected catalogue design server-side", async () => {
  const endpoint = await Deno.readTextFile("supabase/functions/create-gift/index.ts");
  assert(endpoint.includes('from("gift_card_designs")'), "Gift creation must resolve the selected design from the database.");
  assert(endpoint.includes('.eq("publication_status", "published")'), "Gift creation must reject unpublished designs.");
  assert(endpoint.includes('.eq("is_active", true)'), "Gift creation must reject paused designs.");
  assert(endpoint.includes("catalogue_card_design: catalogueCardSnapshot"), "The trusted design configuration must be snapshotted with the gift.");
  assert(endpoint.includes("previousCatalogueId !== (input.cardCatalogueDesignId ?? null)"), "Idempotent retries must not silently change the selected card.");
});
