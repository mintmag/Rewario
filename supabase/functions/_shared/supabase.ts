
/**
 * Rewario — Shared Supabase Client
 *
 * Responsibilities:
 * - Create user-authenticated Supabase clients.
 * - Create anonymous Supabase clients.
 * - Create privileged server-side Supabase clients.
 * - Validate Supabase environment configuration.
 * - Keep service-role credentials isolated from user requests.
 *
 * Security:
 * - Never expose the service-role key to frontend code.
 * - Never forward a user's Authorization header to the service-role client.
 * - Never log Supabase credentials.
 */

import {
  createClient,
  type SupabaseClient,
} from "npm:@supabase/supabase-js@2";

export interface SupabaseEnvironment {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

export interface SupabaseClientOptions {
  auth?: {
    persistSession?: boolean;
    autoRefreshToken?: boolean;
    detectSessionInUrl?: boolean;
  };
}

export class SupabaseConfigurationError extends Error {
  readonly code = "SUPABASE_CONFIGURATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "SupabaseConfigurationError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function readEnvironmentVariable(
  name: string,
): string | undefined {
  try {
    const value = Deno.env.get(name);
    return value?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validates the configured Supabase URL.
 *
 * HTTPS is required except for local development hosts.
 */
function validateSupabaseUrl(value: string): string {
  let parsed: URL;

  try {
    parsed = new URL(value);
  } catch {
    throw new SupabaseConfigurationError(
      "The configured Supabase URL is invalid.",
    );
  }

  const isLocalHost = [
    "localhost",
    "127.0.0.1",
    "::1",
  ].includes(parsed.hostname);

  if (
    parsed.protocol !== "https:" &&
    !(isLocalHost && parsed.protocol === "http:")
  ) {
    throw new SupabaseConfigurationError(
      "The Supabase URL must use HTTPS.",
    );
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new SupabaseConfigurationError(
      "The Supabase URL contains unsupported components.",
    );
  }

  return parsed.origin;
}

/**
 * Reads and validates all required Supabase environment variables.
 *
 * Expected variables:
 * SUPABASE_URL
 * SUPABASE_ANON_KEY
 * SUPABASE_SERVICE_ROLE_KEY
 *
 * This function must only be used in server-side Edge Function code.
 */
export function getSupabaseEnvironment(): SupabaseEnvironment {
  const rawUrl = readEnvironmentVariable("SUPABASE_URL");
  const anonKey = readEnvironmentVariable("SUPABASE_ANON_KEY");
  const serviceRoleKey = readEnvironmentVariable(
    "SUPABASE_SERVICE_ROLE_KEY",
  );

  if (!rawUrl) {
    throw new SupabaseConfigurationError(
      "SUPABASE_URL is not configured.",
    );
  }

  if (!anonKey) {
    throw new SupabaseConfigurationError(
      "SUPABASE_ANON_KEY is not configured.",
    );
  }

  if (!serviceRoleKey) {
    throw new SupabaseConfigurationError(
      "SUPABASE_SERVICE_ROLE_KEY is not configured.",
    );
  }

  const url = validateSupabaseUrl(rawUrl);

  if (anonKey === serviceRoleKey) {
    throw new SupabaseConfigurationError(
      "The anonymous and service-role keys must be different.",
    );
  }

  return {
    url,
    anonKey,
    serviceRoleKey,
  };
}

/**
 * Checks that the required Supabase environment is available.
 *
 * Does not return or expose credentials.
 */
export function assertSupabaseEnvironment(): void {
  getSupabaseEnvironment();
}

/**
 * Creates a client using the anonymous key.
 *
 * Use this for operations that do not require an authenticated
 * user session. Database access remains subject to RLS.
 */
export function createSupabaseAnonymousClient(): SupabaseClient {
  const environment = getSupabaseEnvironment();

  return createClient(
    environment.url,
    environment.anonKey,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}

/**
 * Extracts a valid Bearer authorization header.
 */
function requireBearerAuthorization(
  request: Request,
): string {
  const authorization = request.headers.get("Authorization");

  if (!authorization) {
    throw new Error(
      "An Authorization Bearer token is required.",
    );
  }

  const match = authorization.match(/^Bearer\s+(\S+)$/i);

  if (!match || !match[1]) {
    throw new Error(
      "The Authorization header must contain a Bearer token.",
    );
  }

  return `Bearer ${match[1]}`;
}

/**
 * Creates a user-scoped Supabase client.
 *
 * The user's JWT is forwarded to Supabase so that database
 * queries execute under the user's authenticated identity.
 *
 * RLS policies remain responsible for authorising database access.
 *
 * Do not use this client for privileged administrative operations.
 */
export function createSupabaseUserClient(
  request: Request,
): SupabaseClient {
  const environment = getSupabaseEnvironment();
  const authorization = requireBearerAuthorization(request);

  return createClient(
    environment.url,
    environment.anonKey,
    {
      global: {
        headers: {
          Authorization: authorization,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}

/**
 * Creates a privileged server-side Supabase client.
 *
 * This client bypasses Row Level Security.
 *
 * Use only after the Edge Function has performed the necessary
 * authentication, permission and business-rule checks.
 *
 * Never return this client or its credentials to the browser.
 * Never forward the incoming user's Authorization header.
 */
export function createSupabaseServiceRoleClient(): SupabaseClient {
  const environment = getSupabaseEnvironment();

  return createClient(
    environment.url,
    environment.serviceRoleKey,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    },
  );
}

/**
 * Type guard for Supabase configuration errors.
 */
export function isSupabaseConfigurationError(
  error: unknown,
): error is SupabaseConfigurationError {
  return error instanceof SupabaseConfigurationError;
}
