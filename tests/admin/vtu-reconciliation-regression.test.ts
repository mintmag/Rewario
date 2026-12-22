function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("VTU reconciliation page is private and linked from administration", async () => {
  const page = await Deno.readTextFile(new URL("../../admin/vtu-reconciliation/index.html", import.meta.url));
  const navigation = await Deno.readTextFile(new URL("../../admin/index.html", import.meta.url));
  assertIncludes(page, 'name="robots" content="noindex,nofollow,noarchive"', "private admin page");
  assertIncludes(page, 'src="/admin/vtu-reconciliation/vtu-reconciliation.js"', "page controller");
  assertIncludes(navigation, 'href="/admin/vtu-reconciliation/"', "admin navigation link");
});

Deno.test("VTU reconciliation endpoint is global-super-admin-only and read-only", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-vtu-reconciliation/index.ts", import.meta.url));
  assertIncludes(endpoint, "requireAuthenticatedUser(request, userClient)", "authenticated administrator");
  assertIncludes(endpoint, 'role.role_key === "super_admin"', "super-admin role");
  assertIncludes(endpoint, 'role.scope_type === "global" && role.scope_id === "*"', "global scope");
  assertIncludes(endpoint, 'allowedMethods: ["GET"]', "read-only HTTP method");
  assertIncludes(endpoint, 'limit: 60, windowSeconds: 900', "persistent request rate limit");
  assertIncludes(endpoint, '.in("status", [...ACTIVE])', "default outstanding transaction filter");
  for (const privateField of ["recipient_phone", "user_id", "provider_request_id", "provider_transaction_id", "provider_response_summary"]) {
    if (endpoint.includes(privateField)) throw new Error("Admin reconciliation response must not select " + privateField);
  }
  if (endpoint.includes("record_vtu_provider_outcome") || endpoint.includes("reserve_vtu_purchase")) {
    throw new Error("Read-only reconciliation must not mutate VTU transactions or ledger entries.");
  }
});

Deno.test("VTU reconciliation UI uses text-only rendering and bounded paging", async () => {
  const script = await Deno.readTextFile(new URL("../../admin/vtu-reconciliation/vtu-reconciliation.js", import.meta.url));
  assertIncludes(script, "document.createElement", "safe DOM rendering");
  assertIncludes(script, "textContent", "text-only transaction rendering");
  assertIncludes(script, "PAGE_SIZE=25", "bounded page size");
  assertIncludes(script, "cache:\"no-store\"", "non-cacheable private response");
  if (script.includes("innerHTML")) throw new Error("Transaction values must never be inserted as HTML.");
});
