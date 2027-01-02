import {
  buildDigitalCardCatalogueRows,
  digitalCardDesignToRendererInput,
  getDigitalCardOccasionTitle,
  DIGITAL_CARD_CATEGORIES,
} from "./digital-card-catalogue.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function categoryRows() {
  return DIGITAL_CARD_CATEGORIES.map((category_code, index) => ({
    id: "10000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    category_code,
    category_name: category_code,
    is_active: true,
  }));
}

Deno.test("digital catalogue generator creates exactly 320 unique, published digital designs", () => {
  const rows = buildDigitalCardCatalogueRows(categoryRows());
  assert(rows.length === 320, "Expected 320 designs.");
  assert(new Set(rows.map((row) => row.design_code)).size === 320, "Design codes must be unique.");
  const compositions = rows.map((row) => JSON.stringify({
    elements: row.decoration_config.elements,
    palette: row.theme_config.palette,
    flower: row.layout_config.flower_placement,
    heart: row.layout_config.heart_placement,
    heartCount: row.layout_config.heart_count,
    roseCount: row.layout_config.rose_count,
    roseScale: row.layout_config.rose_scale,
  }));
  assert(new Set(compositions).size === 320, "Every card must have a distinct artwork composition, not just a unique name.");
  assert(rows.every((row) => row.publication_status === "published" && row.is_active), "All seed designs should be publishable.");
  assert(rows.every((row) => row.supported_contexts.length === 1 && row.supported_contexts[0] === "digital_gift"), "Digital designs must not silently become physical print designs.");
  assert(rows.every((row) => row.is_premium === false && row.premium_price_minor === null), "No unapproved design fees may be invented.");
  assert(rows.every((row) => !("size_tier" in row) && !("paper_weight_gsm" in row)), "Digital designs must not have physical print selectors.");
});

Deno.test("digital catalogue requires every approved active category", () => {
  const rows = categoryRows().slice(0, -1);
  let failed = false;
  try {
    buildDigitalCardCatalogueRows(rows);
  } catch (error) {
    failed = error instanceof Error && error.message.includes("missing active categories");
  }
  assert(failed, "Missing categories must fail closed rather than seed a partial catalogue.");
});

Deno.test("renderer projection accepts only known catalogue motifs and supported layout values", () => {
  const row = buildDigitalCardCatalogueRows(categoryRows())[0];
  const rendered = digitalCardDesignToRendererInput(row, {
    message: "Happy birthday",
    recipient: "Ada",
    sender: "Chika",
  });
  assert(rendered.palette === row.theme_config.palette, "Palette should match the stored design.");
  assert(rendered.elements.length === row.decoration_config.elements.length, "All authored motif elements should be retained.");
  assert(rendered.message === "Happy birthday" && rendered.recipient === "Ada" && rendered.sender === "Chika", "Customer copy should remain independent of the artwork.");
});


Deno.test("the ready-made collection includes condolences and encouragement and a featured luxury birthday design", () => {
  const categories = categoryRows();
  const rows = buildDigitalCardCatalogueRows(categories);
  const birthday = rows.find((row) => row.category_id === categories[0].id && row.decoration_config.motif_code === "rose-heart");
  assert(birthday?.design_name === "Birthday — Red Roses & Gold Heart", "The promised luxury birthday card must be in the ready-made catalogue.");
  assert(birthday?.theme_config.palette === "burgundy", "The featured birthday artwork must use the burgundy palette.");
  assert(birthday?.decoration_config.elements.includes("rose") && birthday?.decoration_config.elements.includes("heart") && birthday?.decoration_config.elements.includes("ribbon"), "The featured birthday artwork must include roses, a heart and a ribbon.");
  assert(birthday?.layout_config.rose_count === 4 && birthday?.layout_config.rose_scale === 1.25, "The featured birthday artwork must use a fuller floral composition.");
  assert(DIGITAL_CARD_CATEGORIES.includes("condolences"), "Condolences must be a first-class occasion.");
  assert(DIGITAL_CARD_CATEGORIES.includes("encouragement"), "Encouragement must be a first-class occasion.");
});


Deno.test("ready-made digital card categories receive customer-facing front-cover headings", () => {
  const expected: Record<string, string> = {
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
  for (const [category, heading] of Object.entries(expected)) {
    assert(getDigitalCardOccasionTitle(category) === heading, "Incorrect front-cover heading for " + category);
  }
  assert(getDigitalCardOccasionTitle("unknown") === "A Thoughtful Gift", "Unknown categories must use the safe fallback.");
});
