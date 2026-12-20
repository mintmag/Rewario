import { listMarketplaceCatalogue } from "./services/marketplace.service.js";

const grid = document.querySelector("#marketplace-products");
const status = document.querySelector("#marketplace-status");
const categoryRoot = document.querySelector("#marketplace-categories");
const searchInput = document.querySelector("#marketplace-search");
const searchButton = document.querySelector("#marketplace-search-button");
const loadMore = document.querySelector("#marketplace-load-more");
const productDialog = document.querySelector("#marketplace-product-dialog");
const dialogContent = document.querySelector("#marketplace-dialog-content");
const dialogClose = document.querySelector("#marketplace-dialog-close");
let activeCategory = "";
let offset = 0;
let currentSearch = "";
let loading = false;
let hasMore = false;
let categoriesLoaded = false;
const productsById = new Map();

function setStatus(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function renderCategories(categories) {
  if (categoriesLoaded) return;
  categoriesLoaded = true;
  const fragment = document.createDocumentFragment();
  for (const category of categories) {
    const button = element("button", "category-chip", category.name);
    button.type = "button";
    button.dataset.category = category.slug;
    fragment.append(button);
  }
  categoryRoot.append(fragment);
}
function showProduct(product) {
  dialogContent.replaceChildren();
  const layout = element("div", "marketplace-dialog-product");
  const media = element("div", "marketplace-dialog-media");
  const primary = product.images?.find((item) => item.primary) || product.images?.[0];
  if (primary?.url) {
    const image = element("img");
    image.src = primary.url;
    image.alt = primary.alt || product.name;
    image.loading = "eager";
    image.decoding = "async";
    media.append(image);
  } else media.append(element("span", "marketplace-image-placeholder", "REWARIO"));
  const details = element("div", "marketplace-dialog-details");
  details.append(
    element("p", "eyebrow", product.category?.name || "THE REWARIO COLLECTION"),
    element("h2", "", product.name)
  );
  if (product.brand) details.append(element("p", "marketplace-dialog-brand", product.brand));
  details.append(element("p", "marketplace-dialog-description", product.description || product.short_description || "A considered choice from the Rewario collection."));
  const facts = element("dl", "marketplace-product-facts");
  const addFact = (label, value) => {
    if (!value) return;
    facts.append(element("dt", "", label), element("dd", "", value));
  };
  addFact("Collection", product.category?.name);
  addFact("Product type", product.type?.replaceAll("_", " "));
  addFact("Condition", product.condition?.replaceAll("_", " "));
  addFact("Gift eligible", product.gift_eligible ? "Yes — subject to gift rules" : "Not currently gift eligible");
  addFact("Fulfilment", product.delivery_required ? "Delivery required" : "Delivery or collection options confirmed by location");
  addFact("Warranty", product.warranty);
  details.append(facts);
  if (product.availability?.length) {
    const heading = element("h3", "marketplace-availability-heading", "Regional availability guidance");
    const list = element("ul", "marketplace-region-list");
    product.availability.slice(0, 12).forEach((entry) => {
      const place = [entry.city, entry.state].filter(Boolean).join(", ") || entry.country;
      const modes = [entry.delivery_supported ? "Delivery" : "", entry.collection_supported ? "Collection" : ""].filter(Boolean).join(" · ");
      const label = [place, entry.status?.replaceAll("_", " "), modes].filter(Boolean).join(" — ");
      list.append(element("li", "", label));
    });
    details.append(heading, list);
  } else {
    details.append(element("p", "marketplace-availability", "Location-specific merchant availability will be checked when a recipient's delivery or collection location is provided."));
  }
  layout.append(media, details);
  dialogContent.append(layout);
  if (!productDialog.open) productDialog.showModal();
}
function renderProducts(products, append = false) {
  if (!append) grid.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const product of products) {
    productsById.set(product.id, product);
    const card = element("article", "marketplace-product-card");
    const media = element("div", "marketplace-product-media");
    const primaryImage = product.images?.find((item) => item.primary) || product.images?.[0];
    if (primaryImage?.url) {
      const image = element("img");
      image.src = primaryImage.url;
      image.alt = primaryImage.alt || product.name;
      image.loading = "lazy";
      image.decoding = "async";
      media.append(image);
    } else media.append(element("span", "marketplace-image-placeholder", "REWARIO"));
    const details = element("div", "marketplace-product-details");
    details.append(
      element("p", "eyebrow", product.category?.name || "THE REWARIO COLLECTION"),
      element("h2", "", product.name),
      element("p", "marketplace-product-description", product.short_description || "A considered choice from the Rewario collection."),
      element("p", "marketplace-availability", product.availability_summary === "location_dependent"
        ? "Availability depends on delivery location"
        : "Availability confirmed at checkout")
    );
    const action = element("button", "marketplace-product-action", "Explore product");
    action.type = "button";
    action.dataset.productId = product.id;
    action.setAttribute("aria-label", "Explore " + product.name);
    details.append(action);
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
    if (!append) productsById.clear();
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
grid.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-product-id]");
  if (!button) return;
  const product = productsById.get(button.dataset.productId);
  if (product) showProduct(product);
});
dialogClose.addEventListener("click", () => productDialog.close());
productDialog.addEventListener("click", (event) => {
  if (event.target === productDialog) productDialog.close();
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
