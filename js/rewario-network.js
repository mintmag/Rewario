/**
 * Public Rewario Network logo strip.
 *
 * Only add businesses after their relationship is active and written permission
 * for public logo display has been recorded. Never populate this list with
 * prospects, pending applications or unapproved brands.
 *
 * This customer-facing module intentionally starts empty. A future public,
 * server-authorised directory can replace this static data source.
 */
const approvedPublicNetwork = [];

const categoryLabels = {
  suppliers: "Marketplace suppliers",
  merchants: "Gift redemption merchants",
  service_partners: "Service partners",
  logistics_partners: "Delivery partners"
};

function renderNetwork(root, entries) {
  const validEntries = entries.filter((entry) =>
    entry &&
    Object.hasOwn(categoryLabels, entry.category) &&
    typeof entry.name === "string" &&
    entry.name.trim() &&
    typeof entry.logoUrl === "string" &&
    /^https:\/\//i.test(entry.logoUrl) &&
    entry.publicDisplayApproved === true &&
    entry.relationshipStatus === "active"
  );

  if (!validEntries.length) return;

  const heading = document.createElement("h2");
  heading.className = "footer-network-heading";
  heading.textContent = "The Rewario Network";
  root.append(heading);

  for (const [category, label] of Object.entries(categoryLabels)) {
    const groupEntries = validEntries.filter((entry) => entry.category === category);
    if (!groupEntries.length) continue;

    const group = document.createElement("section");
    group.className = "footer-network-group";
    const title = document.createElement("h3");
    title.textContent = label;
    const list = document.createElement("div");
    list.className = "footer-network-logos";

    for (const entry of groupEntries) {
      const logo = document.createElement("img");
      logo.src = entry.logoUrl;
      logo.alt = entry.name.trim();
      logo.loading = "lazy";
      logo.decoding = "async";
      logo.referrerPolicy = "no-referrer";
      logo.className = "footer-network-logo";
      if (typeof entry.websiteUrl === "string" && /^https:\/\//i.test(entry.websiteUrl)) {
        const link = document.createElement("a");
        link.href = entry.websiteUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.setAttribute("aria-label", entry.name.trim());
        link.append(logo);
        list.append(link);
      } else {
        list.append(logo);
      }
    }

    group.append(title, list);
    root.append(group);
  }

  if (root.querySelector(".footer-network-group")) root.hidden = false;
}

const networkRoot = document.querySelector("[data-rewario-network]");
if (networkRoot) renderNetwork(networkRoot, approvedPublicNetwork);
