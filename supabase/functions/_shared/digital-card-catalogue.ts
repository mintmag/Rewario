export const DIGITAL_CARD_CATEGORIES = [
  "birthday", "wedding", "anniversary", "romance", "condolences",
  "mothers-day", "fathers-day", "graduation", "congratulations", "thank-you",
  "encouragement", "christmas", "eid", "new-baby", "corporate", "just-because",
] as const;

const OCCASION_TITLES: Record<string, string> = {
  birthday: "Happy Birthday",
  wedding: "Happy Wedding",
  anniversary: "Happy Anniversary",
  romance: "With Love",
  condolences: "With Deepest Sympathy",
  "mothers-day": "Happy Mother's Day",
  "fathers-day": "Happy Father's Day",
  graduation: "Congratulations, Graduate",
  congratulations: "Congratulations",
  "thank-you": "Thank You",
  encouragement: "You Are Amazing",
  christmas: "Merry Christmas",
  eid: "Eid Mubarak",
  "new-baby": "Welcome, Little One",
  corporate: "With Appreciation",
  "just-because": "Just Because",
};

export function getDigitalCardOccasionTitle(categoryCode: string): string {
  return OCCASION_TITLES[categoryCode] ?? "A Thoughtful Gift";
}

type DigitalCardCategory = typeof DIGITAL_CARD_CATEGORIES[number];
type CategoryRow = {
  id: string;
  category_code: string;
  category_name: string;
  is_active: boolean;
};
type DigitalCardSeedRow = {
  category_id: string;
  design_code: string;
  design_name: string;
  design_description: string;
  design_type: "corporate" | "standard";
  supported_contexts: string[];
  design_version: number;
  aspect_ratio: string;
  layout_config: Record<string, string | number>;
  theme_config: { palette: string };
  typography_config: Record<string, string>;
  decoration_config: { elements: string[]; motif_code: string };
  is_premium: boolean;
  premium_price_minor: null;
  currency_code: string;
  is_featured: boolean;
  is_active: boolean;
  publication_status: string;
  display_order: number;
};
type RendererDesign = {
  layout_config?: Record<string, unknown> | null;
  theme_config?: Record<string, unknown> | null;
  decoration_config?: Record<string, unknown> | null;
};
type RendererCopy = { message?: string; recipient?: string; sender?: string };
type RendererInput = {
  theme: string;
  palette: string;
  elements: string[];
  heartPlacement: string;
  flowerPlacement: string;
  heartCount: number;
  roseCount: number;
  roseScale: number;
  message: string;
  recipient: string;
  sender: string;
};

const MOTIFS = [
  ["rose-heart", "Rose & Heart", ["rose", "heart", "ribbon"]],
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
] as const;

const PALETTES = [
  "burgundy", "champagne", "emerald", "blush", "ivory",
  "midnight", "crimson", "lavender", "ocean", "sage",
] as const;

const FLOWER_PLACEMENTS = [
  "balanced", "top", "bottom", "upper-left", "upper-right",
  "lower-left", "lower-right",
] as const;
const HEART_PLACEMENTS = [
  "balanced", "upper-left", "upper-right", "center",
] as const;

const THEME_BY_CATEGORY: Record<DigitalCardCategory, string> = {
  birthday: "birthday",
  wedding: "celebration",
  anniversary: "romantic",
  romance: "romantic",
  "mothers-day": "elegant",
  "fathers-day": "elegant",
  graduation: "celebration",
  congratulations: "celebration",
  "thank-you": "elegant",
  "condolences": "elegant",
  "encouragement": "elegant",
  christmas: "celebration",
  eid: "elegant",
  "new-baby": "celebration",
  corporate: "corporate",
  "just-because": "elegant",
};

function titleCase(value: string): string {
  return value.split(/[-_ ]+/).map((part) =>
    part ? part[0].toUpperCase() + part.slice(1) : ""
  ).join(" ");
}

function isOneOf<T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === "string" && values.includes(value as T[number]);
}

export function buildDigitalCardCatalogueRows(categoryRows: CategoryRow[]): DigitalCardSeedRow[] {
  const categories = new Map<DigitalCardCategory, CategoryRow>();
  for (const row of Array.isArray(categoryRows) ? categoryRows : []) {
    if (row && isOneOf(DIGITAL_CARD_CATEGORIES, row.category_code) &&
        typeof row.id === "string" && row.is_active === true) {
      categories.set(row.category_code, row);
    }
  }
  const missing = DIGITAL_CARD_CATEGORIES.filter((code) => !categories.has(code));
  if (missing.length) {
    throw new Error("The digital card catalogue is missing active categories: " + missing.join(", "));
  }

  const rows: DigitalCardSeedRow[] = [];
  for (let categoryIndex = 0; categoryIndex < DIGITAL_CARD_CATEGORIES.length; categoryIndex++) {
    const categoryCode = DIGITAL_CARD_CATEGORIES[categoryIndex];
    const category = categories.get(categoryCode);
    if (!category) throw new Error("An active digital card category could not be resolved.");
    for (let motifIndex = 0; motifIndex < MOTIFS.length; motifIndex++) {
      const [motifCode, motifName, elements] = MOTIFS[motifIndex];
      const elementList: readonly string[] = elements;
      const palette = PALETTES[(motifIndex + categoryIndex * 3) % PALETTES.length];
      const flowerPlacement = FLOWER_PLACEMENTS[(motifIndex + categoryIndex) % FLOWER_PLACEMENTS.length];
      const heartPlacement = HEART_PLACEMENTS[(motifIndex + categoryIndex) % HEART_PLACEMENTS.length];
      const categoryName = category.category_name || titleCase(categoryCode);
      const designCode = "rw-digital-" + categoryCode + "-" + motifCode;
      const displayOrder = (categoryIndex + 1) * 100 + motifIndex + 1;
      rows.push({
        category_id: category.id,
        design_code: designCode,
        design_name: categoryCode === "birthday" && motifIndex === 0
          ? "Birthday — Red Roses & Gold Heart"
          : categoryName + " — " + motifName,
        design_description: categoryCode === "birthday" && motifIndex === 0
          ? "A luxury deep-burgundy birthday card with red roses, a champagne-gold heart and refined Rewario detailing. Add your own message; the artwork is ready to select."
          : "A Rewario " + titleCase(palette) + " composition for " +
            categoryName.toLowerCase() + ", featuring " + motifName.toLowerCase() +
            " artwork and editable personal wording.",
        design_type: categoryCode === "corporate" ? "corporate" : "standard",
        supported_contexts: ["digital_gift"],
        design_version: 1,
        aspect_ratio: "portrait",
        layout_config: {
          theme: THEME_BY_CATEGORY[categoryCode],
          heart_placement: categoryCode === "birthday" && motifIndex === 0 ? "upper-right" : heartPlacement,
          flower_placement: flowerPlacement,
          heart_count: categoryCode === "birthday" && motifIndex === 0 ? 2 : elementList.includes("heart") ? 2 + ((motifIndex + categoryIndex) % 3) : 0,
          rose_count: categoryCode === "birthday" && motifIndex === 0 ? 4 : elementList.some((item: string) => ["rose", "tulip", "sunflower", "lily"].includes(item))
            ? 2 + ((motifIndex + categoryIndex) % 3) : 0,
          rose_scale: categoryCode === "birthday" && motifIndex === 0 ? 1.25 : [0.82, 0.94, 1, 1.12, 1.24][(motifIndex + categoryIndex) % 5],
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

export function digitalCardDesignToRendererInput(
  row: RendererDesign,
  copy: RendererCopy = {},
): RendererInput {
  const layout = row?.layout_config && typeof row.layout_config === "object" ? row.layout_config : {};
  const theme = row?.theme_config && typeof row.theme_config === "object" ? row.theme_config : {};
  const decoration = row?.decoration_config && typeof row.decoration_config === "object" ? row.decoration_config : {};
  const rawElements = Array.isArray(decoration.elements) ? decoration.elements : [];
  const elements = rawElements.filter((item): item is string =>
    typeof item === "string" && MOTIFS.some((motif) => (motif[2] as readonly string[]).includes(item))
  );
  const palette = isOneOf(PALETTES, theme.palette) ? theme.palette : "champagne";
  const heartPlacement = isOneOf(HEART_PLACEMENTS, layout.heart_placement) ? layout.heart_placement : "balanced";
  const flowerPlacement = isOneOf(FLOWER_PLACEMENTS, layout.flower_placement) ? layout.flower_placement : "balanced";
  return {
    theme: typeof layout.theme === "string" ? layout.theme : "elegant",
    palette,
    elements,
    heartPlacement,
    flowerPlacement,
    heartCount: Number.isInteger(layout.heart_count) ? Math.max(0, Math.min(8, layout.heart_count as number)) : 2,
    roseCount: Number.isInteger(layout.rose_count) ? Math.max(0, Math.min(8, layout.rose_count as number)) : 2,
    roseScale: typeof layout.rose_scale === "number" ? Math.max(0.65, Math.min(1.8, layout.rose_scale)) : 1,
    message: typeof copy.message === "string" ? copy.message : "",
    recipient: typeof copy.recipient === "string" ? copy.recipient : "",
    sender: typeof copy.sender === "string" ? copy.sender : "",
  };
}
