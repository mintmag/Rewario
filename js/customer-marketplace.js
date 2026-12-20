import { listMarketplaceCatalogue } from "./services/marketplace.service.js";

const grid = document.querySelector("#marketplace-products");
const status = document.querySelector("#marketplace-status");
const categoryRoot = document.querySelector("#marketplace-categories");
const searchInput = document.querySelector("#marketplace-search");
const searchButton = document.querySelector("#marketplace-search-button");
const loadMore = document.querySelector("#marketplace-load-more");
let activeCategory = "";
let offset = 0;
let currentSearch = "";
let loading = false;
let hasMore = false;
let categoriesLoaded = false;

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function renderCategories(categories) {
  if (categoriesLoaded) return;
  categoriesLoaded = true;
  const fragment = document.createDocumentFragment();
  for (const category of categories) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "category-chip";
    button.dataset.category = category.slug;
    button.textContent = category.name;
    fragment.append(button);
  }
  categoryRoot.append(fragment);
}
function renderProducts(products, append = false) {
  if (!append) grid.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const product of products) {
    const card = document.createElement("article");
    card.className = "marketplace-product-card";
    const media = document.createElement("div");
    media.className = "marketplace-product-media";
    const primaryImage = product.images?.find((item) => item.primary) || product.images?.[0];
    if (primaryImage?.url) {
      const image = document.createElement("img");
      image.src = primaryImage.url;
      image.alt = primaryImage.alt || product.name;
      image.loading = "lazy";
      image.decoding = "async";
      media.append(image);
    } else {
      const placeholder = document.createElement("span");
      placeholder.className = "marketplace-image-placeholder";
      placeholder.textContent = "REWARIO";
      media.append(placeholder);
    }
    const details = document.createElement("div");
    details.className = "marketplace-product-details";
    const category = document.createElement("p");
    category.className = "eyebrow";
    category.textContent = product.category?.name || "THE REWARIO COLLECTION";
    const title = document.createElement("h2");
    title.textContent = product.name;
    const description = document.createElement("p");
    description.className = "marketplace-product-description";
    description.textContent = product.short_description || "A considered choice from the Rewario collection.";
    const availability = document.createElement("p");
    availability.className = "marketplace-availability";
    availability.textContent = product.availability_summary === "location_dependent"
      ? "Availability depends on delivery location"
      : "Availability confirmed at checkout";
    details.append(category, title, description, availability);
    card.append(media, details);
    fragment.append(card);
  }
  grid.append(fragment);
}
function updateCategoryState() {
  categoryRoot.querySelectorAll("[data-category]").forEach((button) => {
    const active = button.dataset.category === activeCategory;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}
async function load({ append = false } = {}) {
  if (loading) return;
  loading = true;
  loadMore.disabled = true;
  setStatus(append ? "Loading more products…" : "Curating the collection…");
  try {
    const data = await listMarketplaceCatalogue({ search: currentSearch, category: activeCategory, offset });
    renderCategories(data.categories);
    renderProducts(data.products, append);
    hasMore = data.page?.has_more === true;
    offset += data.products.length;
    loadMore.hidden = !hasMore;
    if (!data.products.length && !append) setStatus("No products match this selection yet. Try another search or collection.");
    else setStatus(data.products.length ? `${offset} products loaded. Final availability is confirmed for the recipient's location.` : "You have reached the end of this collection.");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : "The marketplace could not be loaded. Please try again.", "error");
    if (!append) grid.replaceChildren();
  } finally {
    loading = false;
    loadMore.disabled = false;
  }
}
function resetAndLoad() {
  offset = 0;
  hasMore = false;
  updateCategoryState();
  load();
}
categoryRoot.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-category]");
  if (!button) return;
  activeCategory = button.dataset.category || "";
  resetAndLoad();
});
searchButton.addEventListener("click", () => {
  currentSearch = searchInput.value.trim().slice(0, 80);
  resetAndLoad();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    currentSearch = searchInput.value.trim().slice(0, 80);
    resetAndLoad();
  }
});
loadMore.addEventListener("click", () => { if (hasMore) load({ append: true }); });
load();
