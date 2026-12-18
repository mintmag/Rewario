import { getSupabaseClient } from "../supabase.js";

export async function invokeAuthenticatedFunction(name, body, idempotencyKey) {
  const headers = idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {};
  const { data, error } = await getSupabaseClient().functions.invoke(name, { body, headers });
  if (error) {
    let message = error.message || "The Rewario service could not complete the request.";
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.clone().json();
        if (typeof payload?.message === "string") message = payload.message;
      } catch { /* Keep the SDK's safe error message. */ }
    }
    throw new Error(message);
  }
  if (!data || data.success !== true || !data.data) {
    throw new Error(data?.message || "The Rewario service returned an invalid response.");
  }
  return data.data;
}
