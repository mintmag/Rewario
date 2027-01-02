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
  for (const key of ["occasion", "relationship", "key_points", "draft", "refinement_instructions"]) {
    if (options[key] !== undefined) {
      if (typeof options[key] !== "string") throw new TypeError("Message context must be text.");
      const maximum = key === "refinement_instructions" ? 500 : key === "key_points" ? 1000 : key === "draft" ? 4000 : 80;
      if (options[key].length > maximum) throw new TypeError("Message context is too long.");
      payload[key] = options[key].trim();
    }
  }
  if (payload.mode === "refine" && !payload.draft) throw new TypeError("Add the message you want to refine.");
  if (payload.mode === "generate" && !payload.occasion && !payload.key_points) {
    throw new TypeError("Add an occasion or a few notes before generating.");
  }
  const result = await invokeAuthenticatedFunction("generate-message", payload);
  if (typeof result.message !== "string" || !result.message.trim()) {
    throw new Error("The message service returned an invalid response.");
  }
  return {
    message: result.message.trim(),
    engine: typeof result.engine === "string" ? result.engine : "unknown",
    note: typeof result.note === "string" ? result.note : "",
  };
}
