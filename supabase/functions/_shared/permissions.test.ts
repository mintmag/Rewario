import { canAccessScope, getUserAuthorization, hasPermission, requireAnyPermission, requirePermission, requireRole } from "./permissions.ts";

type Row = Record<string, unknown>;

function createPermissionClient(rows: {
  user_roles?: Row[];
  user_permissions?: Row[];
  role_permissions?: Row[];
}) {
  return {
    from(table: string) {
      let equality: Record<string, string> = {};
      let included: { column: string; values: string[] } | null = null;
      const query: any = {
        select(_columns: string) { return query; },
        eq(column: string, value: string) {
          equality = { ...equality, [column]: value };
          return query;
        },
        in(column: string, values: string[]) {
          included = { column, values };
          return query;
        },
        then(resolve: (value: { data: Row[]; error: null }) => unknown, reject?: (reason: unknown) => unknown) {
          let data = (rows[table as keyof typeof rows] ?? []).filter((row) =>
            Object.entries(equality).every(([key, value]) => row[key] === value)
          );
          if (included) {
            const filter = included as { column: string; values: string[] };
            data = data.filter((row) => filter.values.includes(String(row[filter.column])));
          }
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const userId = "50000000-0000-4000-8000-000000000001";

Deno.test("permission resolution requires the exact regional role scope", async () => {
  const client = createPermissionClient({
    user_roles: [{ user_id: userId, role_key: "fulfilment_manager", scope_type: "country", scope_id: "NG" }],
    role_permissions: [{ role_key: "fulfilment_manager", permission_key: "manage_gift_redemptions" }],
  });

  assert(await hasPermission(userId, "manage_gift_redemptions", client, { scopeType: "country", scopeId: "NG" }), "Nigeria role should grant the permission in Nigeria.");
  assert(!(await hasPermission(userId, "manage_gift_redemptions", client, { scopeType: "country", scopeId: "GH" })), "Nigeria role must not grant the permission in Ghana.");
  assert(!(await hasPermission(userId, "manage_gift_redemptions", client, { scopeType: "state", scopeId: "PL" })), "Country role must not silently expand to a state scope.");
});

Deno.test("permission resolution accepts global roles and active scoped delegations only", async () => {
  const globalClient = createPermissionClient({
    user_roles: [{ user_id: userId, role_key: "super_admin", scope_type: "global", scope_id: "*" }],
  });
  const globalAuth = await getUserAuthorization(userId, globalClient, { scopeType: "country", scopeId: "NG" });
  assert(globalAuth.isSuperAdmin && globalAuth.permissions.includes("*"), "Global Super Admin should have platform-wide authority.");

  const delegatedClient = createPermissionClient({
    user_permissions: [
      { user_id: userId, permission_key: "manage_gift_redemptions", scope_type: "country", scope_id: "NG", expires_at: null },
      { user_id: userId, permission_key: "manage_gift_redemptions", scope_type: "country", scope_id: "GH", expires_at: "2000-01-01T00:00:00.000Z" },
    ],
  });
  assert(await hasPermission(userId, "manage_gift_redemptions", delegatedClient, { scopeType: "country", scopeId: "NG" }), "Non-expiring Nigeria delegation should be active.");
  assert(!(await hasPermission(userId, "manage_gift_redemptions", delegatedClient, { scopeType: "country", scopeId: "GH" })), "Expired Ghana delegation must not grant access.");
});


Deno.test("permission guards reject missing permissions and roles", async () => {
  const client = createPermissionClient({
    user_roles: [{ user_id: userId, role_key: "support_agent", scope_type: "country", scope_id: "NG" }],
    role_permissions: [{ role_key: "support_agent", permission_key: "view_support_cases" }],
  });

  let permissionDenied = false;
  try {
    await requirePermission(userId, "manage_gift_redemptions", client, { scopeType: "country", scopeId: "NG" });
  } catch {
    permissionDenied = true;
  }
  assert(permissionDenied, "A support agent must not pass a gift-redemption permission guard.");

  let roleDenied = false;
  try {
    await requireRole(userId, "fulfilment_manager", client, { scopeType: "country", scopeId: "NG" });
  } catch {
    roleDenied = true;
  }
  assert(roleDenied, "A support agent must not pass the fulfilment-manager role guard.");

  let anyPermissionDenied = false;
  try {
    await requireAnyPermission(userId, ["manage_gift_redemptions", "manage_catalogue"], client, { scopeType: "country", scopeId: "NG" });
  } catch {
    anyPermissionDenied = true;
  }
  assert(anyPermissionDenied, "A user with none of the requested permissions must be denied.");
});

Deno.test("scope access requires a matching role or global Super Admin", async () => {
  const client = createPermissionClient({
    user_roles: [{ user_id: userId, role_key: "support_agent", scope_type: "country", scope_id: "NG" }],
  });

  assert(await canAccessScope(userId, client, { scopeType: "country", scopeId: "NG" }), "Matching country role should allow scope access.");
  assert(!(await canAccessScope(userId, client, { scopeType: "country", scopeId: "GH" })), "A country role must not grant access to another country.");
  assert(!(await canAccessScope(userId, client, { scopeType: "state", scopeId: "PL" })), "A country role must not grant access to a state scope.");
});

Deno.test("invalid permission scopes are rejected before authorization queries", async () => {
  const client = createPermissionClient({});
  let rejected = false;
  try {
    await getUserAuthorization(userId, client, { scopeType: "global", scopeId: "NG" });
  } catch {
    rejected = true;
  }
  assert(rejected, "Global scope must use the wildcard identifier.");
});
