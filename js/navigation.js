const INTERNAL_PATH = /^\/(?!\/)[^\u0000-\u001f]*$/;
export function getSafeInternalPath(value, fallback = "/") {
  if (typeof value !== "string" || !INTERNAL_PATH.test(value)) return fallback;
  try { const origin = globalThis.location?.origin || "https://rewario.invalid"; const parsed = new URL(value, origin); return parsed.origin === origin ? parsed.pathname + parsed.search + parsed.hash : fallback; } catch { return fallback; }
}
export function navigateInternal(value, options = {}) {
  const path = getSafeInternalPath(value, options.fallback || "/");
  if (!globalThis.location || typeof globalThis.location.assign !== "function") return false;
  if (options.replace && typeof globalThis.location.replace === "function") globalThis.location.replace(path); else globalThis.location.assign(path);
  return true;
}
