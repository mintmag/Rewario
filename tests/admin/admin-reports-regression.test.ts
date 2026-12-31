function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": missing " + value);
}

Deno.test("admin reports workspace is private and linked from the admin navigation", async () => {
  const page = await Deno.readTextFile(new URL("../../admin/reports/index.html", import.meta.url));
  const home = await Deno.readTextFile(new URL("../../admin/index.html", import.meta.url));
  assertIncludes(page, 'name="robots" content="noindex,nofollow,noarchive"', "private admin reports page");
  assertIncludes(page, 'id="reports-results"', "report results container");
  assertIncludes(home, 'href="/admin/reports/"', "admin reports navigation");
});

Deno.test("reports page uses the global Super Admin SLA endpoint and bounded no-store requests", async () => {
  const script = await Deno.readTextFile(new URL("../../admin/reports/reports.js", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../admin/reports/index.html", import.meta.url));
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-support-sla-report/index.ts", import.meta.url));
  assertIncludes(script, "/functions/v1/admin-support-sla-report", "aggregate report endpoint");
  assertIncludes(script, 'cache:"no-store"', "uncached reporting request");
  assertIncludes(script, "90*24*60*60*1000", "90-day reporting bound");
  assertIncludes(page, "Export CSV", "CSV export control");
  assertIncludes(endpoint, 'r.role_key==="super_admin"', "global Super Admin role");
  assertIncludes(endpoint, 'r.scope_type==="global"', "global role scope");
  assertIncludes(endpoint, 'r.scope_id==="*"', "global wildcard scope");
  assertIncludes(endpoint, "Only the global Super Admin can view platform-wide SLA reports", "server-side access denial");
  if (/recipient_name|recipient_email|recipient_phone|message_body/i.test(endpoint)) throw new Error("SLA reports must not expose customer PII or message bodies.");
  if (script.includes("innerHTML")) throw new Error("Reports must render using safe DOM APIs.");
});
