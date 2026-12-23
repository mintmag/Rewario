function assertIncludes(source: string, value: string, label: string) {
  if (!source.includes(value)) throw new Error(label + ": missing " + value);
}

Deno.test("staff and permissions page is private and linked from administration", async () => {
  const page = await Deno.readTextFile(new URL("../../admin/staff/index.html", import.meta.url));
  const home = await Deno.readTextFile(new URL("../../admin/index.html", import.meta.url));
  assertIncludes(page, 'name="robots" content="noindex,nofollow,noarchive"', "private staff page");
  assertIncludes(page, 'id="staff-role-grid"', "role catalogue");
  assertIncludes(page, 'id="staff-assignment-rows"', "assignment scope table");
  assertIncludes(page, "read-only", "read-only governance disclosure");
  assertIncludes(home, 'href="/admin/staff/"', "staff navigation link");
});

Deno.test("staff directory is server-restricted to the sole global Super Admin and exposes no user identities", async () => {
  const endpoint = await Deno.readTextFile(new URL("../../supabase/functions/admin-staff-directory/index.ts", import.meta.url));
  const page = await Deno.readTextFile(new URL("../../admin/staff/staff.js", import.meta.url));
  assertIncludes(endpoint, 'eq("role_key", "super_admin")', "Super Admin role check");
  assertIncludes(endpoint, 'eq("scope_type", "global")', "global scope check");
  assertIncludes(endpoint, 'eq("scope_id", "*")', "global wildcard check");
  assertIncludes(endpoint, "role_permissions", "role permission mapping");
  assertIncludes(endpoint, '.neq("role_key", "customer")', "exclude customer accounts from staff assignment counts");
  assertIncludes(endpoint, "assignments", "scope assignment summary");
  assertIncludes(page, "/functions/v1/admin-staff-directory", "server-authorised directory request");
  if (/select\(["'][^"']*user_id|email|phone/i.test(endpoint)) throw new Error("Staff directory must not expose user identities or contact details.");
  if (page.includes("innerHTML")) throw new Error("Staff directory must use safe DOM rendering.");
});
