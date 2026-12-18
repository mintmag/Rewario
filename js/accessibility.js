export function announce(message, options = {}) {
  if (!globalThis.document || typeof message !== "string" || !message.trim()) return null;
  const region = globalThis.document.createElement("div");
  region.setAttribute("role", options.assertive ? "alert" : "status"); region.setAttribute("aria-live", options.assertive ? "assertive" : "polite"); region.setAttribute("aria-atomic", "true"); region.className = "rw-sr-only"; region.textContent = message.trim(); globalThis.document.body.append(region);
  globalThis.requestAnimationFrame?.(() => region.remove()); return region;
}
export function focusFirstInvalid(form) { const invalid = form?.querySelector?.('[aria-invalid="true"], :invalid'); if (!invalid?.focus) return false; invalid.focus(); return true; }
export function prefersReducedMotion() { return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches); }
