
/**
 * REWARIO — SHARED EDGE FUNCTION AUTHENTICATION
 *
 * File: supabase/functions/_shared/auth.ts
 *
 * Responsibilities:
 * - Extract Supabase bearer access tokens.
 * - Verify authenticated users with Supabase Auth.
 * - Reject missing, expired and invalid tokens.
 * - Support optional authentication.
 * - Provide verified authenticated user IDs.
 * - Prevent frontend-supplied user IDs from being
 *   treated as proof of identity.
 *
 * SECURITY:
 * - Never trust user IDs supplied in request bodies.
 * - Never decode a JWT and assume it is valid.
 * - Always verify access tokens through Supabase Auth.
 * - Never expose access tokens in error messages.
 */

// ============================================================
// 1. SHARED TYPES
// ============================================================

export interface AuthenticatedUser {
  id: string;
  email?: string;
  phone?: string;
  aud?: string;
  role?: string;
  created_at?: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
}

export interface SupabaseAuthClient<TUser extends AuthenticatedUser> {
  auth: {
    getUser(
      jwt?: string,
    ): Promise<{
      data: {
        user: TUser | null;
      };
      error: unknown | null;
    }>;
  };
}


// ============================================================
// 2. AUTHENTICATION ERROR
// ============================================================

export class AuthenticationError extends Error {
  public readonly status = 401;
  public readonly code: string;

  constructor(
    message = "Authentication is required.",
    code = "UNAUTHENTICATED",
  ) {
    super(message);

    this.name = "AuthenticationError";
    this.code = code;
  }
}


// ============================================================
// 3. EXTRACT BEARER ACCESS TOKEN
// ============================================================

export function getBearerToken(
  request: Request,
): string {
  const authorization =
    request.headers.get("authorization");

  if (!authorization) {
    throw new AuthenticationError(
      "Authentication token is required.",
      "MISSING_ACCESS_TOKEN",
    );
  }

  const match = authorization.match(
    /^Bearer\s+([^\s]+)$/i,
  );

  if (!match || !match[1]) {
    throw new AuthenticationError(
      "Invalid authorization header.",
      "INVALID_AUTHORIZATION_HEADER",
    );
  }

  return match[1];
}


// ============================================================
// 4. VERIFY ACCESS TOKEN WITH SUPABASE AUTH
// ============================================================

export async function requireAuthenticatedUser<
  TUser extends AuthenticatedUser,
>(
  request: Request,
  supabase: SupabaseAuthClient<TUser>,
): Promise<TUser> {

  const accessToken = getBearerToken(request);

  let result: Awaited<
    ReturnType<typeof supabase.auth.getUser>
  >;

  try {
    result = await supabase.auth.getUser(accessToken);
  } catch {
    throw new AuthenticationError(
      "Unable to verify authentication.",
      "AUTHENTICATION_VERIFICATION_FAILED",
    );
  }

  if (result.error || !result.data.user) {
    throw new AuthenticationError(
      "Your session is invalid or has expired. Please sign in again.",
      "INVALID_OR_EXPIRED_ACCESS_TOKEN",
    );
  }

  const user = result.data.user;

  if (
    typeof user.id !== "string" ||
    user.id.trim().length === 0
  ) {
    throw new AuthenticationError(
      "Authenticated user identity is invalid.",
      "INVALID_AUTHENTICATED_USER",
    );
  }

  return user;
}


// ============================================================
// 5. OPTIONAL AUTHENTICATION
// ============================================================

export async function getOptionalAuthenticatedUser<
  TUser extends AuthenticatedUser,
>(
  request: Request,
  supabase: SupabaseAuthClient<TUser>,
): Promise<TUser | null> {

  const authorization =
    request.headers.get("authorization");

  if (!authorization) {
    return null;
  }

  return await requireAuthenticatedUser(
    request,
    supabase,
  );
}


// ============================================================
// 6. GET VERIFIED AUTHENTICATED USER ID
// ============================================================

export async function requireAuthenticatedUserId<
  TUser extends AuthenticatedUser,
>(
  request: Request,
  supabase: SupabaseAuthClient<TUser>,
): Promise<string> {

  const user = await requireAuthenticatedUser(
    request,
    supabase,
  );

  return user.id;
}


// ============================================================
// 7. VERIFY REQUESTED USER OWNERSHIP
// ============================================================

/**
 * Use this when an operation is restricted to the
 * authenticated user's own account or resource.
 *
 * The authenticated user ID always comes from the
 * verified Supabase access token.
 *
 * requestedUserId is only compared against that identity.
 */

export function assertAuthenticatedUserOwnership(
  authenticatedUserId: string,
  requestedUserId: string,
): void {

  if (
    !authenticatedUserId ||
    !requestedUserId ||
    authenticatedUserId !== requestedUserId
  ) {
    throw new AuthenticationError(
      "You are not authorised to perform this operation for that user.",
      "USER_OWNERSHIP_MISMATCH",
    );
  }
}


// ============================================================
// 8. IDENTIFY AUTHENTICATION ERRORS
// ============================================================

export function isAuthenticationError(
  error: unknown,
): error is AuthenticationError {
  return error instanceof AuthenticationError;
}


// ============================================================
// 9. EXPORT COMPLETE
// ============================================================
