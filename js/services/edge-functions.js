import { getSupabaseClient } from "../supabase.js";

export class EdgeFunctionError extends Error {
  constructor(message, status = 0, code = "EDGE_FUNCTION_ERROR", functionName = "") {
    super(message);
    this.name = "EdgeFunctionError";
    this.status = status;
    this.code = code;
    this.functionName = functionName;
  }
}

function publicFunctionError(error, functionName) {
  let message = error?.message || "The Rewario service could not complete the request.";
  let status = 0;
  let code = "EDGE_FUNCTION_ERROR";

  if (error?.context instanceof Response) {
    status = error.context.status;
    try {
      const payload = error.context.clone().json();
      // Supabase SDK responses may expose an asynchronous JSON body.
      return payload.then((body) => {
        if (typeof body?.message === "string") message = body.message;
        if (typeof body?.error?.code === "string") code = body.error.code;
        if (status === 404) {
          message = "This Rewario service is not deployed yet. Please try again later.";
          code = "FUNCTION_NOT_DEPLOYED";
        }
        if (status === 401) message = "Your session has expired. Please sign in again.";
        if (status === 403) message = "This request is not permitted from this website or account.";
        return new EdgeFunctionError(message, status, code, functionName);
      }).catch(() => new EdgeFunctionError(message, status, code, functionName));
    } catch { /* Keep the SDK's safe message. */ }
  }

  if (/failed to send a request to the edge function|fetch failed|networkerror|load failed/i.test(message)) {
    message = "Rewario could not reach the gift service. The service may still be deploying, or its website access settings may need attention. Your gift has not been submitted. Please try again shortly.";
    code = "FUNCTION_UNREACHABLE";
  }
  return new EdgeFunctionError(message, status, code, functionName);
}

export async function invokeAuthenticatedFunction(name, body, idempotencyKey) {
  const headers = idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {};
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body, headers });
  if (error) throw await publicFunctionError(error, name);
  if (!data || data.success !== true || !data.data) {
    throw new Error(data?.message || "The Rewario service returned an invalid response.");
  }
  return data.data;
}
