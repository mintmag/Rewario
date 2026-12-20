import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { getAuthErrorMessage } from "./auth-errors.js";

Deno.test("maps recognized authentication codes to safe customer messages", () => {
  assertEquals(getAuthErrorMessage({ code: "invalid_credentials", message: "private provider detail" }, "login"), "The email address or password could not be verified.");
  assertEquals(getAuthErrorMessage({ code: "email_not_confirmed" }, "login"), "Please confirm your email address before signing in.");
});

Deno.test("does not expose unknown provider messages", () => {
  const result = getAuthErrorMessage({ code: "unknown_internal_code", message: "database host and trace" }, "signup");
  assertEquals(result, "We could not create your account. Please review your details and try again.");
  if (result.includes("database host") || result.includes("trace")) throw new Error("Internal error details leaked.");
});

Deno.test("uses safe fallback for unknown actions and malformed errors", () => {
  assertEquals(getAuthErrorMessage("raw provider response", "unknown"), "Your request could not be completed. Please try again.");
});
