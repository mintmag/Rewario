let politeRegion = null;
let assertiveRegion = null;

function getLiveRegion(assertive = false) {
  const document = globalThis.document;
  if (!document?.createElement || !document.body) return null;

  let region = assertive ? assertiveRegion : politeRegion;
  if (region?.isConnected) return region;

  region = document.createElement("div");
  region.setAttribute("role", assertive ? "alert" : "status");
  region.setAttribute("aria-live", assertive ? "assertive" : "polite");
  region.setAttribute("aria-atomic", "true");
  region.className = "rw-sr-only";
  document.body.append(region);

  if (assertive) assertiveRegion = region;
  else politeRegion = region;
  return region;
}

/**
 * Announces a message through a persistent live region.
 * Persistent regions avoid removing the announcement before assistive
 * technology has had an opportunity to observe it.
 */
export function announce(message, options = {}) {
  if (typeof message !== "string" || !message.trim()) return null;

  const region = getLiveRegion(Boolean(options.assertive));
  if (!region) return null;

  const text = message.trim();
  region.textContent = "";

  const update = () => {
    if (region.isConnected) region.textContent = text;
  };

  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(update);
  } else {
    update();
  }

  return region;
}

export function focusFirstInvalid(form) {
  const invalid = form?.querySelector?.('[aria-invalid="true"], :invalid');
  if (!invalid?.focus) return false;
  invalid.focus();
  return true;
}

export function prefersReducedMotion() {
  return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}
