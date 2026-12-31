import { listMarketplaceCatalogue, listMarketplaceProductStores } from "./services/marketplace.service.js";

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
let merchantLookupSequence = 0;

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
function formatNaira(amountMinor) {
  const amount = Number(amountMinor) / 100;
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 2 }).format(amount)
    : "Price confirmed by Rewario";
}
function renderMerchantStores(root, stores) {
  root.replaceChildren();
  if (!stores.length) {
    root.append(element("p", "marketplace-no-stores", "No participating merchant listings were found for this location yet. Try another nearby city or check again later."));
    return;
  }
  const list = element("div", "marketplace-store-list");
  for (const item of stores) {
    const card = element("article", "marketplace-store-card");
    const heading = element("div", "marketplace-store-heading");
    heading.append(element("h4", "", item.merchant.name), element("span", "marketplace-store-price", formatNaira(item.price.amount_minor)));
    const address = [item.store.address_line_1, item.store.address_line_2, item.store.city, item.store.state, item.store.postal_code].filter(Boolean).join(", ");
    card.append(heading, element("p", "marketplace-store-name", item.store.name), element("p", "marketplace-store-address", address));
    const meta = element("p", "marketplace-store-meta", [
      item.availability.replaceAll("_", " "),
      item.fulfilment_modes.map((mode) => mode === "collection" ? "Store collection" : "Delivery").join(" · "),
      item.gift_order_supported ? "Gift redemption eligible" : "Standard purchase listing"
    ].join(" · "));
    card.append(meta);
    if (item.store.public_phone) {
      const phone = element("a", "marketplace-store-phone", "Call store");
      phone.href = "tel:" + item.store.public_phone;
      card.append(phone);
    }
    if (item.price_checked_at) {
      const checked = new Date(item.price_checked_at);
      if (!Number.isNaN(checked.valueOf())) card.append(element("p", "marketplace-store-timestamp", "Price last checked: " + checked.toLocaleString("en-NG")));
    }
    list.append(card);
  }
  root.append(list);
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
  details.lastChild.id = "marketplace-dialog-title";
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
      list.append(element("li", "", [place, entry.status?.replaceAll("_", " "), modes].filter(Boolean).join(" — ")));
    });
    details.append(heading, list);
  }
  layout.append(media, details);
  dialogContent.append(layout);

  const merchantSection = element("section", "marketplace-merchant-availability");
  merchantSection.append(
    element("h3", "marketplace-availability-heading", "Find a participating merchant"),
    element("p", "marketplace-dialog-description", "Choose the recipient's state and city to see participating Rewario merchant stores, their addresses, indicative prices and fulfilment options.")
  );
  const controls = element("div", "marketplace-location-controls");
  const stateLabel = element("label", "", "State");
  const stateSelect = element("select", "marketplace-location-select");
  stateSelect.append(new Option("Choose a state", ""));
  const cityLabel = element("label", "", "City");
  const citySelect = element("select", "marketplace-location-select");
  citySelect.append(new Option("Choose a city", ""));
  citySelect.disabled = true;
  stateLabel.append(stateSelect);
  cityLabel.append(citySelect);
  controls.append(stateLabel, cityLabel);
  const storeStatus = element("p", "marketplace-store-status", "Loading locations…");
  storeStatus.setAttribute("role", "status");
  const storeResults = element("div", "marketplace-store-results");
  merchantSection.append(controls, storeStatus, storeResults);
  merchantSection.append(element("p", "marketplace-dialog-note", "Prices and stock are indicative until Rewario confirms the current merchant listing and recipient's exact fulfilment address. This lookup does not reserve stock or place an order."));
  dialogContent.append(merchantSection);

  (async () => {
    const requestId = ++merchantLookupSequence;
    try {
      const data = await listMarketplaceProductStores({ productId: product.id });
      if (requestId !== merchantLookupSequence) return;
      for (const state of data.locations.states) {
        const option = new Option(state.name, state.code);
        stateSelect.add(option);
      }
      storeStatus.textContent = "Choose a state to find available stores.";
    } catch (error) {
      storeStatus.textContent = "We couldn't load locations just now. Please try again.";
    }
  })();
  stateSelect.addEventListener("change", async () => {
    const requestId = ++merchantLookupSequence;
    citySelect.replaceChildren(new Option("Choose a city", ""));
    citySelect.disabled = true;
    storeResults.replaceChildren();
    if (!stateSelect.value) {
      storeStatus.textContent = "Select a state to continue.";
      return;
    }
    storeStatus.textContent = "Loading cities…";
    try {
      const data = await listMarketplaceProductStores({ productId: product.id, stateCode: stateSelect.value });
      if (requestId !== merchantLookupSequence) return;
      for (const city of data.locations.cities) citySelect.add(new Option(city.name, city.id));
      citySelect.disabled = data.locations.cities.length === 0;
      storeStatus.textContent = data.locations.cities.length ? "Choose the recipient's city to see available stores." : "We don't have participating stores listed in this area yet.";
    } catch (error) {
      storeStatus.textContent = "We couldn't load cities just now. Please try again.";
    }
  });
  citySelect.addEventListener("change", async () => {
    const requestId = ++merchantLookupSequence;
    storeResults.replaceChildren();
    if (!citySelect.value) {
      storeStatus.textContent = "Select a city to view merchant stores.";
      return;
    }
    storeStatus.textContent = "Checking available stores…";
    try {
      const data = await listMarketplaceProductStores({ productId: product.id, stateCode: stateSelect.value, cityId: citySelect.value });
      if (requestId !== merchantLookupSequence) return;
      renderMerchantStores(storeResults, data.stores);
      storeStatus.textContent = data.stores.length
        ? `${data.stores.length} participating listing(s) found in the selected city.`
        : "No participating merchant listing was found in this city yet.";
    } catch (error) {
      storeStatus.textContent = "We couldn't check store availability just now. Please try again.";
    }
  });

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
    if (!data.products.length && !append) {
      if (data.empty_state_code === "NO_APPROVED_COLLECTION_OPTIONS") {
        setStatus("Merchant collection options will appear here after Rewario approves its first merchant partners, active stores and eligible product listings. No merchant products are currently available for collection.");
      } else {
        setStatus("No products match this selection yet. Try another search or collection.");
      }
    } else {
      setStatus(data.products.length
        ? `${offset} products loaded. Final availability is confirmed for the recipient's location.`
        : "You have reached the end of this collection.");
    }
  } catch (error) {
    setStatus("We couldn't load the collection just now. Please try again.", "error");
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
