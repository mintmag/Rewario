import { inspectRecipientPortrait, releaseRecipientPortrait } from "./services/recipient-portrait.service.js";

export function bindRecipientPortrait({ input, preview, status, removeButton, consent, layout }) {
  let current = null;
  const clear = () => {
    releaseRecipientPortrait(current);
    current = null;
    if (preview) {
      preview.removeAttribute("src");
      preview.hidden = true;
    }
    if (removeButton) removeButton.hidden = true;
    if (input) input.value = "";
    if (status) status.textContent = "No recipient photo selected. This is optional.";
  };
  input?.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (status) status.textContent = "Checking your photo…";
    try {
      const next = await inspectRecipientPortrait(file);
      releaseRecipientPortrait(current);
      current = next;
      if (preview) {
        preview.src = next.previewUrl;
        preview.hidden = false;
        preview.alt = "Local preview of the recipient portrait";
        preview.dataset.layout = layout?.value || "framed";
      }
      if (removeButton) removeButton.hidden = false;
      if (status) status.textContent = next.printRecommended
        ? "Photo ready for preview (" + next.width + " × " + next.height + ")."
        : "Photo preview ready (" + next.width + " × " + next.height + "). This may need a higher-resolution original for quality printing.";
    } catch (error) {
      clear();
      if (status) status.textContent = error?.message || "This photo could not be used.";
    }
  });
  removeButton?.addEventListener("click", clear);
  layout?.addEventListener("change", () => {
    if (preview && current) preview.dataset.layout = layout.value;
  });
  return {
    hasPhoto: () => Boolean(current),
    getFile: () => current?.file || null,
    getPresentationStyle: () => layout?.value || "framed",
    hasPermission: () => !current || consent?.checked === true,
    clear,
    destroy: clear,
  };
}
