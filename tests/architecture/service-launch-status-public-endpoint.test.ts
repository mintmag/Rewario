Deno.test("public service launch status uses a rate-limited Edge Function and service-role RPC", async () => {
  const endpointPath = new URL("../../supabase/functions/get-service-launch-status/index.ts", import.meta.url);
  const releasePath = new URL("../../.github/workflows/production-customer-gift-edge-functions.yml", import.meta.url);
  const endpoint = await Deno.readTextFile(endpointPath);
  const release = await Deno.readTextFile(releasePath);

  for (const fragment of [
    "getRequestIpIdentifier",
    "requireRateLimit",
    "createSupabaseRateLimitStore",
    "createSupabaseServiceRoleClient",
    'service.rpc("get_service_launch_status")',
    'allowedMethods: ["GET"]',
  ]) {
    if (!endpoint.includes(fragment)) throw new Error(`Public status endpoint is missing safeguard: ${fragment}`);
  }
  if (!release.includes("get-service-launch-status")) {
    throw new Error("Public service launch status endpoint is missing from the production release workflow.");
  }
  if (!release.includes("list-physical-card-catalogue|get-service-launch-status")) {
    throw new Error("Public service launch status endpoint must deploy with JWT verification disabled because it applies its own rate limit.");
  }
});
