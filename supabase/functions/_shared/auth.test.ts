import {
  assertAuthenticatedUserOwnership,
  AuthenticationError,
  getBearerToken,
  getOptionalAuthenticatedUser,
  isAuthenticationError,
  requireAuthenticatedUser,
  requireAuthenticatedUserId,
} from "./auth.ts";

function request(authorization?: string): Request {
  return new Request("https://rewario.test/edge", {
    headers: authorization ? { authorization } : {},
  });
}

function authClient(
  result: { data: { user: { id: string } | null }; error: unknown | null },
  options: { reject?: boolean } = {},
) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      auth: {
        async getUser(token?: string) {
          calls.push(token ?? "");
          if (options.reject) throw new Error("upstream detail must not leak");
          return result;
        },
      },
    },
  };
}

Deno.test("getBearerToken accepts a single non-empty bearer token", () => {
  assertEquals(getBearerToken(request("Bearer abc.def_123-xyz")), "abc.def_123-xyz");
});

Deno.test("getBearerToken rejects missing, malformed and multi-part headers", () => {
  for (const authorization of [undefined, "", "Basic abc", "Bearer", "Bearer a b", "Bearer  token"]) {
    assertThrows(
      () => getBearerToken(request(authorization)),
      AuthenticationError,
    );
  }
});

Deno.test("requireAuthenticatedUser verifies the bearer token through Supabase Auth", async () => {
  const fixture = authClient({ data: { user: { id: "user-123" } }, error: null });
  const user = await requireAuthenticatedUser(request("Bearer signed-token"), fixture.client);
  assertEquals(user.id, "user-123");
  assertEquals(fixture.calls, ["signed-token"]);
});

Deno.test("requireAuthenticatedUser rejects Auth errors and absent users", async () => {
  const fixtures = [
    authClient({ data: { user: null }, error: null }),
    authClient({ data: { user: { id: "user-123" } }, error: new Error("invalid") }),
  ];
  for (const fixture of fixtures) {
    await assertRejects(
      () => requireAuthenticatedUser(request("Bearer token"), fixture.client),
      AuthenticationError,
    );
  }
});

Deno.test("requireAuthenticatedUser hides Supabase verification exception details", async () => {
  const fixture = authClient(
    { data: { user: null }, error: null },
    { reject: true },
  );
  try {
    await requireAuthenticatedUser(request("Bearer secret-token"), fixture.client);
    throw new Error("Expected authentication failure");
  } catch (error) {
    assertInstanceOf(error, AuthenticationError);
    assertEquals(error.message.includes("upstream detail"), false);
    assertEquals(error.message.includes("secret-token"), false);
  }
});

Deno.test("requireAuthenticatedUser rejects an empty verified identity", async () => {
  const fixture = authClient({ data: { user: { id: "  " } }, error: null });
  await assertRejects(
    () => requireAuthenticatedUser(request("Bearer token"), fixture.client),
    AuthenticationError,
  );
});

Deno.test("optional authentication permits no header but rejects invalid supplied credentials", async () => {
  const fixture = authClient({ data: { user: { id: "user-123" } }, error: null });
  assertEquals(await getOptionalAuthenticatedUser(request(), fixture.client), null);
  await assertRejects(
    () => getOptionalAuthenticatedUser(request("Basic token"), fixture.client),
    AuthenticationError,
  );
  assertEquals(fixture.calls.length, 0);
});

Deno.test("requireAuthenticatedUserId returns only the verified Supabase identity", async () => {
  const fixture = authClient({ data: { user: { id: "verified-user" } }, error: null });
  assertEquals(await requireAuthenticatedUserId(request("Bearer token"), fixture.client), "verified-user");
});

Deno.test("ownership assertion allows only exact authenticated identity matches", () => {
  assertAuthenticatedUserOwnership("user-123", "user-123");
  assertThrows(
    () => assertAuthenticatedUserOwnership("user-123", "attacker-user"),
    AuthenticationError,
  );
  assertThrows(
    () => assertAuthenticatedUserOwnership("", "user-123"),
    AuthenticationError,
  );
});

Deno.test("isAuthenticationError identifies only authentication failures", () => {
  assertEquals(isAuthenticationError(new AuthenticationError()), true);
  assertEquals(isAuthenticationError(new Error("other")), false);
});

function assertEquals(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

function assertThrows(fn: () => unknown, errorClass: new (...args: never[]) => Error): void {
  try {
    fn();
  } catch (error) {
    if (error instanceof errorClass) return;
    throw error;
  }
  throw new Error("Expected function to throw");
}

async function assertRejects(
  fn: () => Promise<unknown>,
  errorClass: new (...args: never[]) => Error,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof errorClass) return;
    throw error;
  }
  throw new Error("Expected promise to reject");
}

function assertInstanceOf(value: unknown, errorClass: new (...args: never[]) => Error): asserts value is Error {
  if (!(value instanceof errorClass)) {
    throw new Error(`Expected instance of ${errorClass.name}`);
  }
}
