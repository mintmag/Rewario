export const DIGITAL_CARD_CATEGORIES = Object.freeze([
  "birthday", "wedding", "anniversary", "romance", "valentines-day",
  "mothers-day", "fathers-day", "graduation", "congratulations", "thank-you",
  "get-well-soon", "christmas", "eid", "new-baby", "corporate", "just-because",
]);

const MOTIFS = Object.freeze([
  ["rose-heart", "Rose & Heart", ["rose", "heart"]],
  ["tulip-ribbon", "Tulip Ribbon", ["tulip", "ribbon"]],
  ["sunflower-leaves", "Sunflower Garden", ["sunflower", "leaves"]],
  ["lily-petals", "Lily Petals", ["lily", "petals"]],
  ["balloon-confetti", "Balloons & Confetti", ["balloons", "confetti"]],
  ["cake-stars", "Celebration Cake", ["cake", "stars"]],
  ["giftbox-ribbon", "Ribboned Gift Box", ["giftbox", "ribbon"]],
  ["crown-stars", "Crown & Starlight", ["crown", "stars"]],
  ["doves-leaves", "Doves & Leaves", ["doves", "leaves"]],
  ["music-geometric", "Musical Geometry", ["music", "geometric"]],
  ["moon-stars", "Moon & Stars", ["moon", "stars"]],
  ["mountain-clouds", "Mountain Clouds", ["mountains", "clouds"]],
  ["butterfly-petals", "Butterfly Petals", ["butterfly", "petals"]],
  ["geometric-ribbon", "Geometric Ribbon", ["geometric", "ribbon"]],
  ["rose-petals", "Rose Petal Study", ["rose", "petals"]],
  ["tulip-butterfly", "Tulip & Butterfly", ["tulip", "butterfly"]],
  ["sunflower-butterfly", "Sunflower & Butterfly", ["sunflower", "butterfly"]],
  ["giftbox-stars", "Gift Box Starlight", ["giftbox", "stars"]],
  ["leaves-moon", "Botanical Moon", ["leaves", "moon"]],
  ["heart-ribbon", "Heart & Ribbon", ["heart", "ribbon"]],
]);

const PALETTES = Object.freeze([
  "champagne", "burgundy", "emerald", "blush", "ivory",
  "midnight", "crimson", "lavender", "ocean", "sage",
]);

const FLOWER_PLACEMENTS = Object.freeze([
  "balanced", "top", "bottom", "upper-left", "upper-right",
  "lower-left", "lower-right",
]);
const HEART_PLACEMENTS = Object.freeze([
  "balanced", "upper-left", "upper-right", "center",
]);

const THEME_BY_CATEGORY = Object.freeze({
  birthday: "birthday",
  wedding: "celebration",
  anniversary: "romantic",
  romance: "romantic",
  "valentines-day": "romantic",
  "mothers-day": "elegant",
  "fathers-day": "elegant",
  graduation: "celebration",
  congratulations: "celebration",
  "thank-you": "elegant",
  "get-well-soon": "elegant",
  christmas: "celebration",
  eid: "elegant",
  "new-baby": "celebration",
  corporate: "corporate",
  "just-because": "elegant",
});

function titleCase(value) {
  return String(value).split(/[-_ ]+/).map((part) =>
    part ? part[0].toUpperCase() + part.slice(1) : ""
  ).join(" ");
}

export function buildDigitalCardCatalogueRows(categoryRows) {
  const categories = new Map(
    (Array.isArray(categoryRows) ? categoryRows : [])
      .filter((row) => row && DIGITAL_CARD_CATEGORIES.includes(row.category_code) &&
        typeof row.id === "string" && row.is_active === true)
      .map((row) => [row.category_code, row]),
  );
  const missing = DIGITAL_CARD_CATEGORIES.filter((code) => !categories.has(code));
  if (missing.length) {
    throw new Error("The digital card catalogue is missing active categories: " + missing.join(", "));
  }

  const rows = [];
  for (let categoryIndex = 0; categoryIndex < DIGITAL_CARD_CATEGORIES.length; categoryIndex++) {
    const categoryCode = DIGITAL_CARD_CATEGORIES[categoryIndex];
    const category = categories.get(categoryCode);
    for (let motifIndex = 0; motifIndex < MOTIFS.length; motifIndex++) {
      const [motifCode, motifName, elements] = MOTIFS[motifIndex];
      const palette = PALETTES[(motifIndex + categoryIndex * 3) % PALETTES.length];
      const flowerPlacement = FLOWER_PLACEMENTS[(motifIndex + categoryIndex) % FLOWER_PLACEMENTS.length];
      const heartPlacement = HEART_PLACEMENTS[(motifIndex + categoryIndex) % HEART_PLACEMENTS.length];
      const categoryName = category.category_name || titleCase(categoryCode);
      const designCode = "rw-digital-" + categoryCode + "-" + motifCode;
      const displayOrder = (categoryIndex + 1) * 100 + motifIndex + 1;
      rows.push({
        category_id: category.id,
        design_code: designCode,
        design_name: categoryName + " — " + motifName,
        design_description: "A Rewario " + titleCase(palette) + " composition for " +
          categoryName.toLowerCase() + ", featuring " + motifName.toLowerCase() +
          " artwork and editable personal wording.",
        design_type: categoryCode === "corporate" ? "corporate" : "standard",
        supported_contexts: ["digital_gift"],
        design_version: 1,
        aspect_ratio: "portrait",
        layout_config: {
          theme: THEME_BY_CATEGORY[categoryCode] || "elegant",
          heart_placement: heartPlacement,
          flower_placement: flowerPlacement,
          heart_count: elements.includes("heart") ? 2 + ((motifIndex + categoryIndex) % 3) : 0,
          rose_count: elements.some((item) => ["rose", "tulip", "sunflower", "lily"].includes(item))
            ? 2 + ((motifIndex + categoryIndex) % 3) : 0,
          rose_scale: [0.82, 0.94, 1, 1.12, 1.24][(motifIndex + categoryIndex) % 5],
        },
        theme_config: { palette },
        typography_config: {
          heading_font: "Georgia",
          body_font: "Georgia",
          heading_style: "editorial",
          copy_style: "personal",
        },
        decoration_config: { elements: [...elements], motif_code: motifCode },
        is_premium: false,
        premium_price_minor: null,
        currency_code: "NGN",
        is_featured: motifIndex < 2,
        is_active: true,
        publication_status: "published",
        display_order: displayOrder,
      });
    }
  }
  if (rows.length !== 320 || new Set(rows.map((row) => row.design_code)).size !== 320) {
    throw new Error("The digital card catalogue must contain exactly 320 unique designs.");
  }
  return rows;
}

export function digitalCardDesignToRendererInput(row, copy = {}) {
  const layout = row?.layout_config && typeof row.layout_config === "object" ? row.layout_config : {};
  const theme = row?.theme_config && typeof row.theme_config === "object" ? row.theme_config : {};
  const decoration = row?.decoration_config && typeof row.decoration_config === "object" ? row.decoration_config : {};
  const elements = Array.isArray(decoration.elements) ? decoration.elements.filter((item) =>
    MOTIFS.some((motif) => motif[2].includes(item))
  ) : [];
  return {
    theme: typeof layout.theme === "string" ? layout.theme : "elegant",
    palette: typeof theme.palette === "string" && PALETTES.includes(theme.palette) ? theme.palette : "champagne",
    elements,
    heartPlacement: HEART_PLACEMENTS.includes(layout.heart_placement) ? layout.heart_placement : "balanced",
    flowerPlacement: FLOWER_PLACEMENTS.includes(layout.flower_placement) ? layout.flower_placement : "balanced",
    heartCount: Number.isInteger(layout.heart_count) ? Math.max(0, Math.min(8, layout.heart_count)) : 2,
    roseCount: Number.isInteger(layout.rose_count) ? Math.max(0, Math.min(8, layout.rose_count)) : 2,
    roseScale: typeof layout.rose_scale === "number" ? Math.max(0.65, Math.min(1.8, layout.rose_scale)) : 1,
    message: typeof copy.message === "string" ? copy.message : "",
    recipient: typeof copy.recipient === "string" ? copy.recipient : "",
    sender: typeof copy.sender === "string" ? copy.sender : "",
  };
}
