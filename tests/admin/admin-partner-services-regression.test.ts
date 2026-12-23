function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": missing " + value);
}

Deno.test("partner services governance page is private and linked from administration", async () => {
  const page = await Deno.readTextFile(new URL("../../admin/partner-services/index.html", import.meta.url));
  const home = await Deno.readTextFile(new URL("../../admin/index.html", import.meta.url));
  assertIncludes(page, 'name="robots" content="noindex,nofollow,noarchive"', "private partner services page");
  assertIncludes(page, 'id="partner-provider-list"', "provider directory");
  assertIncludes(home, 'href="/admin/partner-services/"', "partner services navigation");
});

Deno.test("partner services endpoint is global Super Admin only and redacts integration secrets", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-partner-services-directory/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../admin/partner-services/partner-services.js", import.meta.url));
  assertIncludes(endpoint, 'eq("role_key", "super_admin")', "Super Admin role check");
  assertIncludes(endpoint, 'eq("scope_type", "global")', "global scope check");
  assertIncludes(endpoint, 'eq("scope_id", "*")', "global wildcard check");
  assertIncludes(endpoint, "credentials_configured: Boolean(item.credential_secret_name)", "credential presence only");
  assertIncludes(endpoint, "webhook_secret_configured: Boolean(item.webhook_secret_name)", "webhook secret presence only");
  assertIncludes(page, "/functions/v1/admin-partner-services-directory", "server-authorised partner directory");
  for (const forbidden of ["internal_notes","agreement_document_path","commission_percentage","provider_contact_email","provider_contact_phone","api_key_value","webhook_secret_value"]) {
    if (endpoint.includes(forbidden)) throw new Error("Partner directory must not select or return " + forbidden + ".");
  }
  if (page.includes("innerHTML")) throw new Error("Partner directory must use safe DOM rendering.");
});
