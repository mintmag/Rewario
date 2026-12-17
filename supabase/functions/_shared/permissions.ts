
/**
 * REWARIO
 * Shared Edge Function Permissions
 *
 * Responsibilities:
 * - Resolve assigned user roles.
 * - Resolve role-based permissions.
 * - Resolve individually delegated permissions.
 * - Enforce global and regional administrative scopes.
 * - Enforce delegated permission expiration.
 * - Recognise the sole Super Admin as platform-wide authority.
 *
 * Database source:
 * Migration 003 — roles_and_permissions.sql
 *
 * IMPORTANT:
 * This module must only be used with a trusted server-side
 * Supabase client. Never expose service-role credentials
 * to the frontend.
 */

export type PermissionScopeType =
  | "global"
  | "country"
  | "state"
  | "city";

export interface PermissionScope {
  scopeType: PermissionScopeType;
  scopeId: string;
}

export interface AssignedRole {
  roleKey: string;
  scopeType: PermissionScopeType;
  scopeId: string;
}

export interface DelegatedPermission {
  permissionKey: string;
  scopeType: PermissionScopeType;
  scopeId: string;
  expiresAt: string | null;
}

export interface UserAuthorization {
  userId: string;
  roles: AssignedRole[];
  permissions: string[];
  delegatedPermissions: DelegatedPermission[];
  isSuperAdmin: boolean;
}

interface DatabaseError {
  message?: string;
  code?: string;
}

interface DatabaseResult {
  data: unknown;
  error: DatabaseError | null;
}

interface PermissionQueryBuilder
  extends PromiseLike<DatabaseResult> {
  select(columns: string): PermissionQueryBuilder;
  eq(column: string, value: string): PermissionQueryBuilder;
  in(column: string, values: string[]): PermissionQueryBuilder;
}

interface PermissionSupabaseClient {
  from(table: string): PermissionQueryBuilder;
}

export class PermissionError extends Error {
  readonly status = 403;
  readonly code: string;

  constructor(
    message = "You do not have permission to perform this action.",
    code = "PERMISSION_DENIED",
  ) {
    super(message);
    this.name = "PermissionError";
    this.code = code;
  }
}

export class PermissionDatabaseError extends Error {
  readonly status = 500;
  readonly code = "PERMISSION_LOOKUP_FAILED";

  constructor(message = "Unable to verify user permissions.") {
    super(message);
    this.name = "PermissionDatabaseError";
  }
}

const VALID_SCOPE_TYPES: PermissionScopeType[] = [
  "global",
  "country",
  "state",
  "city",
];

function isValidScopeType(
  value: unknown,
): value is PermissionScopeType {
  return (
    typeof value === "string" &&
    VALID_SCOPE_TYPES.includes(
      value as PermissionScopeType,
    )
  );
}

function validateScope(scope: PermissionScope): void {
  if (!scope || !isValidScopeType(scope.scopeType)) {
    throw new PermissionError(
      "Invalid permission scope.",
      "INVALID_PERMISSION_SCOPE",
    );
  }

  if (
    typeof scope.scopeId !== "string" ||
    scope.scopeId.trim().length === 0
  ) {
    throw new PermissionError(
      "A valid scope identifier is required.",
      "INVALID_PERMISSION_SCOPE",
    );
  }

  if (
    scope.scopeType === "global" &&
    scope.scopeId !== "*"
  ) {
    throw new PermissionError(
      "Global scope must use the wildcard identifier.",
      "INVALID_PERMISSION_SCOPE",
    );
  }

  if (
    scope.scopeType !== "global" &&
    scope.scopeId === "*"
  ) {
    throw new PermissionError(
      "Regional scopes cannot use the global wildcard.",
      "INVALID_PERMISSION_SCOPE",
    );
  }
}

function toRecordArray(
  value: unknown,
): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(
    (item): item is Record<string, unknown> =>
      typeof item === "object" &&
      item !== null &&
      !Array.isArray(item),
  );
}

function throwDatabaseError(
  error: DatabaseError | null,
): void {
  if (error) {
    throw new PermissionDatabaseError(
      error.message || "Permission database query failed.",
    );
  }
}

function isRoleInScope(
  role: AssignedRole,
  requestedScope: PermissionScope,
): boolean {
  if (
    role.scopeType === "global" &&
    role.scopeId === "*"
  ) {
    return true;
  }

  return (
    role.scopeType === requestedScope.scopeType &&
    role.scopeId === requestedScope.scopeId
  );
}

function isPermissionInScope(
  permission: DelegatedPermission,
  requestedScope: PermissionScope,
): boolean {
  if (
    permission.scopeType === "global" &&
    permission.scopeId === "*"
  ) {
    return true;
  }

  return (
    permission.scopeType === requestedScope.scopeType &&
    permission.scopeId === requestedScope.scopeId
  );
}

function isDelegatedPermissionActive(
  permission: DelegatedPermission,
  now: number,
): boolean {
  if (!permission.expiresAt) {
    return true;
  }

  const expiryTime = Date.parse(permission.expiresAt);

  return (
    Number.isFinite(expiryTime) &&
    expiryTime > now
  );
}

/**
 * Resolve the user's roles and permissions for a scope.
 *
 * Only use a trusted server-side Supabase client.
 */
export async function getUserAuthorization(
  userId: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<UserAuthorization> {
  if (
    typeof userId !== "string" ||
    userId.trim().length === 0
  ) {
    throw new PermissionError(
      "A valid authenticated user ID is required.",
      "INVALID_USER_ID",
    );
  }

  validateScope(requestedScope);

  const rolesResult = await supabase
    .from("user_roles")
    .select("role_key, scope_type, scope_id")
    .eq("user_id", userId);

  throwDatabaseError(rolesResult.error);

  const allRoles: AssignedRole[] = toRecordArray(
    rolesResult.data,
  ).map((record) => ({
    roleKey: String(record.role_key),
    scopeType: record.scope_type as PermissionScopeType,
    scopeId: String(record.scope_id),
  })).filter((role) => (
    typeof role.roleKey === "string" &&
    isValidScopeType(role.scopeType) &&
    typeof role.scopeId === "string"
  ));

  const applicableRoles = allRoles.filter((role) =>
    isRoleInScope(role, requestedScope)
  );

  const roleKeys = [
    ...new Set(
      applicableRoles.map((role) => role.roleKey),
    ),
  ];

  const isSuperAdmin = applicableRoles.some(
    (role) => role.roleKey === "super_admin",
  );

  const delegatedResult = await supabase
    .from("user_permissions")
    .select(
      "permission_key, scope_type, scope_id, expires_at",
    )
    .eq("user_id", userId);

  throwDatabaseError(delegatedResult.error);

  const delegatedPermissions: DelegatedPermission[] =
    toRecordArray(delegatedResult.data)
      .map((record) => ({
        permissionKey: String(record.permission_key),
        scopeType: record.scope_type as PermissionScopeType,
        scopeId: String(record.scope_id),
        expiresAt:
          typeof record.expires_at === "string"
            ? record.expires_at
            : null,
      }))
      .filter((permission) => (
        typeof permission.permissionKey === "string" &&
        isValidScopeType(permission.scopeType) &&
        typeof permission.scopeId === "string"
      ));

  let rolePermissionKeys: string[] = [];

  if (roleKeys.length > 0 && !isSuperAdmin) {
    const rolePermissionsResult = await supabase
      .from("role_permissions")
      .select("permission_key, role_key")
      .in("role_key", roleKeys);

    throwDatabaseError(rolePermissionsResult.error);

    rolePermissionKeys = toRecordArray(
      rolePermissionsResult.data,
    )
      .map((record) => record.permission_key)
      .filter(
        (permission): permission is string =>
          typeof permission === "string",
      );
  }

  const now = Date.now();

  const activeDelegatedPermissions =
    delegatedPermissions.filter((permission) => (
      isPermissionInScope(permission, requestedScope) &&
      isDelegatedPermissionActive(permission, now)
    ));

  const delegatedKeys = activeDelegatedPermissions.map(
    (permission) => permission.permissionKey,
  );

  const permissions = isSuperAdmin
    ? ["*"]
    : [
        ...new Set([
          ...rolePermissionKeys,
          ...delegatedKeys,
        ]),
      ];

  return {
    userId,
    roles: applicableRoles,
    permissions,
    delegatedPermissions: activeDelegatedPermissions,
    isSuperAdmin,
  };
}

/**
 * Check whether a user has a particular role
 * within the requested administrative scope.
 */
export async function hasRole(
  userId: string,
  roleKey: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<boolean> {
  if (
    typeof roleKey !== "string" ||
    roleKey.trim().length === 0
  ) {
    return false;
  }

  const authorization = await getUserAuthorization(
    userId,
    supabase,
    requestedScope,
  );

  return authorization.roles.some(
    (role) => role.roleKey === roleKey,
  );
}

/**
 * Check whether a user has a permission.
 *
 * Super Admin has platform-wide permission.
 * Other users must have the permission through
 * a role assignment or an active delegation.
 */
export async function hasPermission(
  userId: string,
  permissionKey: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<boolean> {
  if (
    typeof permissionKey !== "string" ||
    permissionKey.trim().length === 0
  ) {
    return false;
  }

  const authorization = await getUserAuthorization(
    userId,
    supabase,
    requestedScope,
  );

  if (authorization.isSuperAdmin) {
    return true;
  }

  return authorization.permissions.includes(
    permissionKey,
  );
}

/**
 * Require a particular permission.
 *
 * Throws PermissionError when access is denied.
 */
export async function requirePermission(
  userId: string,
  permissionKey: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<void> {
  const allowed = await hasPermission(
    userId,
    permissionKey,
    supabase,
    requestedScope,
  );

  if (!allowed) {
    throw new PermissionError(
      `Permission required: ${permissionKey}`,
      "REQUIRED_PERMISSION_MISSING",
    );
  }
}

/**
 * Require at least one permission from a list.
 */
export async function requireAnyPermission(
  userId: string,
  permissionKeys: string[],
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<void> {
  if (
    !Array.isArray(permissionKeys) ||
    permissionKeys.length === 0 ||
    permissionKeys.some(
      (key) =>
        typeof key !== "string" ||
        key.trim().length === 0,
    )
  ) {
    throw new PermissionError(
      "A valid permission list is required.",
      "INVALID_PERMISSION_LIST",
    );
  }

  const authorization = await getUserAuthorization(
    userId,
    supabase,
    requestedScope,
  );

  if (authorization.isSuperAdmin) {
    return;
  }

  const allowed = permissionKeys.some((key) =>
    authorization.permissions.includes(key)
  );

  if (!allowed) {
    throw new PermissionError(
      "None of the required permissions are assigned.",
      "REQUIRED_PERMISSION_MISSING",
    );
  }
}

/**
 * Require a specific administrative role.
 */
export async function requireRole(
  userId: string,
  roleKey: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope = {
    scopeType: "global",
    scopeId: "*",
  },
): Promise<void> {
  const allowed = await hasRole(
    userId,
    roleKey,
    supabase,
    requestedScope,
  );

  if (!allowed) {
    throw new PermissionError(
      `Administrative role required: ${roleKey}`,
      "REQUIRED_ROLE_MISSING",
    );
  }
}

/**
 * Check whether a user has an applicable
 * role assignment within a requested scope.
 */
export async function canAccessScope(
  userId: string,
  supabase: PermissionSupabaseClient,
  requestedScope: PermissionScope,
): Promise<boolean> {
  const authorization = await getUserAuthorization(
    userId,
    supabase,
    requestedScope,
  );

  return (
    authorization.isSuperAdmin ||
    authorization.roles.length > 0
  );
}

/**
 * Identify permission-related errors.
 */
export function isPermissionError(
  error: unknown,
): error is PermissionError {
  return error instanceof PermissionError;
}

/**
 * Identify permission database errors.
 */
export function isPermissionDatabaseError(
  error: unknown,
): error is PermissionDatabaseError {
  return error instanceof PermissionDatabaseError;
}
