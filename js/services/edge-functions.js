import { getSupabaseClient } from "../supabase.js";

export class EdgeFunctionError extends Error {
  constructor(message, status = 0, code = "EDGE_FUNCTION_ERROR") {
    super(message);
    this.name = "EdgeFunctionError";
    this.status = status;
    this.code = code;
  }
}

export async function invokeAuthenticatedFunction(name, body, idempotencyKey) {
  const headers = idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {};
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body, headers });
  if (error) {
    let message = error.message || "The Rewario service could not complete the request.";
    let status = 0;
    let code = "EDGE_FUNCTION_ERROR";
    if (error.context instanceof Response) {
      status = error.context.status;
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
        if (typeof payload?.error?.code === "string") code = payload.error.code;
      } catch { /* Keep the SDK's safe error message. */ }
    }
    throw new EdgeFunctionError(message, status, code);
  }
  if (!data || data.success !== true || !data.data) {
    throw new Error(data?.message || "The Rewario service returned an invalid response.");
  }
  return data.data;
}
