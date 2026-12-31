if ("serviceWorker" in navigator && (globalThis.isSecureContext || location.hostname === "localhost")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js", { scope: "/" })
      .catch(() => {
        // Offline enhancements are optional; the online app remains usable.
      });
  }, { once: true });
}
