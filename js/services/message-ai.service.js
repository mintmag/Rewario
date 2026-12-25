import { invokeAuthenticatedFunction } from "./edge-functions.js";

const TONES = new Set(["heartfelt", "romantic", "warm", "grateful", "celebratory", "inspirational", "playful", "formal", "corporate"]);
const LENGTHS = new Set(["short", "medium", "long"]);

export async function generateGiftMessage(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Message details are required.");
  }
  const payload = {
    mode: options.mode ?? "generate",
    tone: options.tone ?? "heartfelt",
    length: options.length ?? "medium",
    language: options.language ?? "English",
  };
  if (!["generate", "refine"].includes(payload.mode) || !TONES.has(payload.tone) || !LENGTHS.has(payload.length)) {
    throw new TypeError("Choose a supported message mode, tone and length.");
  }
  for (const key of ["occasion", "relationship", "key_points", "draft"]) {
    if (options[key] !== undefined) {
      if (typeof options[key] !== "string") throw new TypeError("Message context must be text.");
      payload[key] = options[key].trim();
    }
  }
  if (payload.mode === "refine" && !payload.draft) throw new TypeError("Add the message you want to refine.");
  if (payload.mode === "generate" && !payload.occasion && !payload.key_points) {
    throw new TypeError("Add an occasion or a few notes before generating.");
  }
  const result = await invokeAuthenticatedFunction("generate-message", payload);
  const messages = Array.isArray(result.messages)
    ? result.messages.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()).slice(0, 3)
    : (typeof result.message === "string" && result.message.trim() ? [result.message.trim()] : []);
  if (!messages.length) throw new Error("The message service returned an invalid response.");
  return {
    message: messages[0],
    messages,
    engine: typeof result.engine === "string" ? result.engine : "unknown",
    note: typeof result.note === "string" ? result.note : "",
  };
}
