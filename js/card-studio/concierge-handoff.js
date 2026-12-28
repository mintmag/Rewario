const MAX_BRIEF_LENGTH = 1200;
const MAX_HANDOFF_AGE_MS = 24 * 60 * 60 * 1000;
function clean(value, maximum) {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}
export function buildConciergeCardBrief(context = {}) {
  const lines = [];
  const request = clean(context.requestText, 500);
  const occasion = clean(context.occasion, 80);
  const relationship = clean(context.relationship, 80);
  const interests = Array.isArray(context.interests)
    ? context.interests.slice(0, 8).map(value => clean(value, 60)).filter(Boolean)
    : [];
  if (request) lines.push("Sender's idea: " + request);
  if (occasion) lines.push("Occasion: " + occasion);
  if (relationship) lines.push("Recipient relationship: " + relationship);
  if (interests.length) lines.push("Recipient interests: " + interests.join(", "));
  if (!lines.length) return "";
  return ("Create a tasteful, premium Rewario card inspired by this brief. Use visual details that fit the occasion and interests; do not invent personal facts or add unrequested wording.\n" + lines.join("\n")).slice(0, MAX_BRIEF_LENGTH);
}
export function parseConciergeCardHandoff(raw, now = Date.now()) {
  if (typeof raw !== "string" || raw.length > 1800) return "";
  try {
    const value = JSON.parse(raw);
    if (!value || value.version !== 1 || !Number.isFinite(value.createdAt) ||
        now - value.createdAt < 0 || now - value.createdAt > MAX_HANDOFF_AGE_MS) return "";
    return clean(value.instruction, MAX_BRIEF_LENGTH);
  } catch {
    return "";
  }
}
