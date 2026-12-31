import { listDigitalCardCatalogue } from "./services/gift.service.js";
import { composeGiftCardSvg } from "./card-studio/svg-composer.js";

const $ = (selector) => document.querySelector(selector);
const root = $("#digital-card-catalogue");
if (root) {
  const grid = $("#digital-card-design-grid");
  const status = $("#digital-card-catalogue-status");
  const search = $("#digital-card-search");
  const category = $("#digital-card-category");
  const loadMore = $("#digital-card-load-more");
  const selectedInput = $("#digital-card-design-id");
  const selectedName = $("#digital-card-selected-name");
  const selectedPreview = $("#digital-card-selected-preview");
  const selectedDescription = $("#digital-card-selected-description");
  const clearButton = $("#digital-card-clear-selection");
  const PAGE_SIZE = 24;
  let designs = [];
  let visibleCount = PAGE_SIZE;
  let selected = null;
  const objectUrls = new Set();
  let selectedPreviewUrl = null;

  function announce(message, kind = "info") {
    if (!status) return;
    status.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
  }

  function svgFor(design) {
    const layout = design.layout && typeof design.layout === "object" ? design.layout : {};
    const theme = design.theme && typeof design.theme === "object" ? design.theme : {};
    const decoration = design.decoration && typeof design.decoration === "object" ? design.decoration : {};
    const allowed = new Set(["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"]);
    const elements = Array.isArray(decoration.elements) ? decoration.elements.filter((item) => allowed.has(item)) : [];
    return composeGiftCardSvg({
      theme: typeof layout.theme === "string" ? layout.theme : "elegant",
      palette: typeof theme.palette === "string" ? theme.palette : "champagne",
      elements,
      heartPlacement: typeof layout.heart_placement === "string" ? layout.heart_placement : "balanced",
      flowerPlacement: typeof layout.flower_placement === "string" ? layout.flower_placement : "balanced",
      heartCount: Number.isInteger(layout.heart_count) ? layout.heart_count : 2,
      roseCount: Number.isInteger(layout.rose_count) ? layout.rose_count : 2,
      roseScale: typeof layout.rose_scale === "number" ? layout.rose_scale : 1,
      artworkOnly: true,
    });
  }

  function makePreviewUrl(design) {
    const blob = new Blob([svgFor(design)], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    objectUrls.add(url);
    return url;
  }

  function revokePreviews() {
    for (const url of objectUrls) URL.revokeObjectURL(url);
    objectUrls.clear();
  }

  function filteredDesigns() {
    const term = String(search?.value || "").trim().toLowerCase();
    const categoryCode = String(category?.value || "all");
    return designs.filter((design) => {
      const categoryMatch = categoryCode === "all" || design.category?.code === categoryCode;
      const haystack = [design.name, design.description, design.category?.name, design.code].join(" ").toLowerCase();
      return categoryMatch && (!term || haystack.includes(term));
    });
  }

  function selectDesign(design) {
    selected = design;
    selectedInput.value = design.id;
    selectedName.textContent = design.name;
    selectedDescription.textContent = design.description || "A Rewario design, ready for your personal message.";
    if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
    selectedPreviewUrl = URL.createObjectURL(new Blob([svgFor(design)], { type: "image/svg+xml;charset=utf-8" }));
    selectedPreview.src = selectedPreviewUrl;
    selectedPreview.hidden = false;
    clearButton.hidden = false;
    announce("Selected: " + design.name + ". Your wording remains editable and will be saved with this design.");
    render();
  }

  function clearSelection() {
    selected = null;
    selectedInput.value = "";
    selectedName.textContent = "No catalogue design selected";
    selectedDescription.textContent = "Choose a design above, or use Card Studio to create a custom design.";
    if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
    selectedPreviewUrl = null;
    selectedPreview.removeAttribute("src");
    selectedPreview.hidden = true;
    clearButton.hidden = true;
    announce("Catalogue design selection cleared. A saved custom Card Studio design can be used instead.");
    render();
  }

  function render() {
    if (!grid) return;
    revokePreviews();
    const matches = filteredDesigns();
    const page = matches.slice(0, visibleCount);
    grid.replaceChildren();
    if (!page.length) {
      const empty = document.createElement("p");
      empty.className = "digital-card-catalogue__empty";
      empty.textContent = designs.length
        ? "No designs match this search. Try another category or phrase."
        : "The Rewario card collection is being prepared. Please try again shortly.";
      grid.append(empty);
    }
    for (const design of page) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "digital-card-choice";
      card.dataset.designId = design.id;
      card.setAttribute("aria-pressed", selected?.id === design.id ? "true" : "false");
      const image = document.createElement("img");
      image.src = makePreviewUrl(design);
      image.alt = design.name + " card artwork preview";
      image.loading = "lazy";
      const details = document.createElement("span");
      details.className = "digital-card-choice__details";
      const title = document.createElement("strong");
      title.textContent = design.name;
      const label = document.createElement("small");
      label.textContent = design.category?.name || "Rewario design";
      details.append(title, label);
      card.append(image, details);
      card.addEventListener("click", () => selectDesign(design));
      grid.append(card);
    }
    loadMore.hidden = matches.length <= page.length;
    loadMore.textContent = "Show more designs (" + (matches.length - page.length) + " remaining)";
    if (selected) {
      const current = designs.find((item) => item.id === selected.id);
      if (!current) clearSelection();
    }
  }

  function populateCategories() {
    const values = [...new Map(designs.filter((item) => item.category?.code)
      .map((item) => [item.category.code, item.category.name])).entries()];
    category.replaceChildren();
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = "All occasions";
    category.append(all);
    for (const [code, name] of values) {
      const option = document.createElement("option");
      option.value = code;
      option.textContent = name;
      category.append(option);
    }
  }

  async function load() {
    announce("Loading the Rewario card collection…");
    try {
      designs = await listDigitalCardCatalogue();
      if (designs.length !== 320) {
        announce("The published collection currently contains " + designs.length + " designs. Rewario's full 320-design collection is not yet published.", "warning");
      } else {
        announce("Browse " + designs.length + " Rewario designs. Your message can be edited independently of the artwork.");
      }
      populateCategories();
      render();
    } catch (error) {
      announce(error?.message || "The Rewario card collection could not be loaded.", "error");
      grid.replaceChildren();
    }
  }

  search?.addEventListener("input", () => { visibleCount = PAGE_SIZE; render(); });
  category?.addEventListener("change", () => { visibleCount = PAGE_SIZE; render(); });
  loadMore?.addEventListener("click", () => { visibleCount += PAGE_SIZE; render(); });
  clearButton?.addEventListener("click", clearSelection);
  load();
}
