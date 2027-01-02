import{buildConciergeCardBrief,parseConciergeCardHandoff}from"../../js/card-studio/concierge-handoff.js";
import{assert,assertEquals,assertStringIncludes}from"https://deno.land/std@0.224.0/assert/mod.ts";
import{parseDesignInstruction,updateCardCopy}from"../../js/card-studio/instruction-parser.js";
import{composeGiftCardSvg}from"../../js/card-studio/svg-composer.js";
Deno.test("parser recognises romantic roses, hearts and champagne",()=>{const d=parseDesignInstruction("I want a romantic card with red roses, two hearts and a champagne-gold background with an elegant ribbon.");assertEquals(d.theme,"romantic");assertEquals(d.palette,"champagne");for(const x of["rose","heart","ribbon"])assert(d.elements.includes(x));});
Deno.test("parser applies iterative redesign instructions",()=>{const a=parseDesignInstruction("Create a romantic card with roses and hearts."),b=parseDesignInstruction("Make the roses bigger and move the hearts to the upper-right corner.",a);assertEquals(b.roseScale,1.2);assertEquals(b.heartPlacement,"upper-right");const c=parseDesignInstruction("Remove the hearts and change the background to burgundy.",b);assert(!c.elements.includes("heart"));assertEquals(c.palette,"burgundy");});
Deno.test("parser supports minimal design and rejects empty instructions",()=>{const d=parseDesignInstruction("Make it minimalist with no hearts or confetti.");assert(!d.elements.includes("heart"));assert(!d.elements.includes("confetti"));let rejected=false;try{parseDesignInstruction(" ");}catch{rejected=true;}assert(rejected);});
Deno.test("composer emits branded 5:7 SVG and escapes customer copy",()=>{const d=parseDesignInstruction("Romantic card with roses, hearts and gold ribbon."),p=updateCardCopy(d,{recipient:"Ada <3",sender:"Rewario",message:"Happy birthday & much love."}),svg=composeGiftCardSvg(p);assertStringIncludes(svg,'viewBox="0 0 600 840"');assertStringIncludes(svg,"/assets/images/brand/logo.svg");assertStringIncludes(svg,"Ada &lt;3");assertStringIncludes(svg,"Happy birthday &amp; much love.");assert(!svg.includes("<3"));});
Deno.test("composer rejects excessive or control-character copy",()=>{let a=false,b=false;try{composeGiftCardSvg({message:"x".repeat(601)});}catch{a=true;}try{composeGiftCardSvg({sender:"Ada\u0000"});}catch{b=true;}assert(a&&b);});

Deno.test("parser understands additional everyday colour descriptions",()=>{assertEquals(parseDesignInstruction("Make a red and ruby themed card with roses.").palette,"crimson");assertEquals(parseDesignInstruction("Use a soft lilac purple background.").palette,"lavender");assertEquals(parseDesignInstruction("Give it a black tie charcoal look.").palette,"onyx");assertEquals(parseDesignInstruction("Use a sage green background.").palette,"sage");});

Deno.test("parser understands quantities and iterative requests for more decoration",()=>{const first=parseDesignInstruction("Create a card with three roses and two hearts.");assertEquals(first.roseCount,3);assertEquals(first.heartCount,2);const next=parseDesignInstruction("Add more hearts and two more roses.",first);assertEquals(next.heartCount,3);assertEquals(next.roseCount,5);const svg=composeGiftCardSvg(next);assert(svg.includes("viewBox=\"0 0 600 840\""));});


Deno.test("parser recognises distinct tulip, sunflower and lily artwork", () => {
  const tulips = parseDesignInstruction("Create a birthday card with three tulips and gold details.");
  assert(tulips.elements.includes("tulip"));
  assertEquals(tulips.roseCount, 3);
  const sunflowers = parseDesignInstruction("Add two sunflowers to the design.");
  assert(sunflowers.elements.includes("sunflower"));
  assertEquals(sunflowers.roseCount, 2);
  const lilies = parseDesignInstruction("I would like white lilies with a champagne ribbon.");
  assert(lilies.elements.includes("lily"));
  assert(lilies.elements.includes("ribbon"));
});

Deno.test("composer renders the selected flower varieties as SVG artwork", () => {
  for (const flower of ["tulip", "sunflower", "lily"]) {
    const design = parseDesignInstruction("Create a card with two " + (flower === "lily" ? "lilies" : flower + "s") + ".");
    const svg = composeGiftCardSvg(design);
    assertStringIncludes(svg, "<svg");
    assertStringIncludes(svg, flower === "sunflower" ? "#E6B84F" : flower === "lily" ? "stroke-width=\"3\"" : "397A58");
  }
});

Deno.test("flower refinements can remove a selected variety", () => {
  const start = parseDesignInstruction("Create a card with three tulips and two hearts.");
  const refined = parseDesignInstruction("Remove the tulips.", start);
  assert(!refined.elements.includes("tulip"));
  assertEquals(refined.roseCount, 0);
});


Deno.test("flower size refinements apply to tulips and lilies", () => {
  const tulip = parseDesignInstruction("Make the tulips bigger.", parseDesignInstruction("Create a card with two tulips."));
  assertEquals(tulip.roseScale, 1.2);
  const lily = parseDesignInstruction("Make the lilies smaller.", parseDesignInstruction("Create a card with two lilies."));
  assertEquals(lily.roseScale, 0.8);
});


Deno.test("first prompt uses the requested flower without adding an unrelated default rose", () => {
  const design = parseDesignInstruction("Create a card with two sunflowers.");
  assert(design.elements.includes("sunflower"));
  assert(!design.elements.includes("rose"));
  assertEquals(design.roseCount, 2);
});


Deno.test("flower placement refines independently from heart placement", () => {
  const base = parseDesignInstruction("Create a card with two tulips and three hearts.");
  const refined = parseDesignInstruction("Move the flowers to the upper-left and keep the hearts in the upper-right.", base);
  assertEquals(refined.flowerPlacement, "upper-left");
  assertEquals(refined.heartPlacement, "upper-right");
  const svg = composeGiftCardSvg(refined);
  assertStringIncludes(svg, "translate(95 115)");
  assertStringIncludes(svg, "M490 127.92");
});

Deno.test("flower placement supports top, bottom and lower corners", () => {
  assertEquals(parseDesignInstruction("Place the flowers at the top.").flowerPlacement, "top");
  assertEquals(parseDesignInstruction("Move the flowers to the bottom.").flowerPlacement, "bottom");
  assertEquals(parseDesignInstruction("Put the lilies in the lower-right corner.").flowerPlacement, "lower-right");
});


Deno.test("heart-only placement does not move flowers and flower-only placement does not move hearts", () => {
  const start = parseDesignInstruction("Create a card with roses and hearts.");
  const hearts = parseDesignInstruction("Move the hearts to the upper-left.", start);
  assertEquals(hearts.heartPlacement, "upper-left");
  assertEquals(hearts.flowerPlacement, "balanced");
  const flowers = parseDesignInstruction("Move the flowers to the lower-right.", hearts);
  assertEquals(flowers.flowerPlacement, "lower-right");
  assertEquals(flowers.heartPlacement, "upper-left");
});

Deno.test("Card Studio recognises and draws non-floral design motifs",()=>{const d=parseDesignInstruction("Create a birthday card with balloons, a cake, a crown and confetti.");for(const x of ["balloons","cake","crown","confetti"])assert(d.elements.includes(x));const r=parseDesignInstruction("Add butterflies, doves and a crescent moon.");for(const x of ["butterfly","doves","moon"])assert(r.elements.includes(x));const svg=composeGiftCardSvg(parseDesignInstruction("Create a card with a gift box, geometric patterns and music notes."));for(const x of ["translate(300 430)","circle cx=\"300\"","M190 330"])assert(svg.includes(x));});

Deno.test("Card Studio style presets map to complete visual treatments",()=>{const cases=[["watercolor","lavender",["petals","clouds"]],["vintage","champagne",["ribbon","stars"]],["gold foil","onyx",["geometric","stars"]],["art deco","onyx",["geometric","ribbon"]],["abstract art","lavender",["geometric","confetti"]],["mountain landscape","ocean",["clouds","moon"]],["botanical","sage",["leaves","petals"]],["editorial","ivory",["geometric"]],["celestial","midnight",["moon","stars"]],["paper-cut","blush",["geometric","petals"]]] as const;for(const [prompt,palette,motifs] of cases){const d=parseDesignInstruction("Create a "+prompt+" gift card.");assertEquals(d.palette,palette,prompt+" palette");for(const motif of motifs)assert(d.elements.includes(motif),prompt+" motif "+motif);const svg=composeGiftCardSvg(d);assertStringIncludes(svg,"<svg");}});

Deno.test("landscape presets include mountain artwork",()=>{const d=parseDesignInstruction("Create a mountain landscape gift card.");assert(d.elements.includes("mountains"));const svg=composeGiftCardSvg(d);assertStringIncludes(svg,"L190 430");});

Deno.test("Concierge context creates a bounded card brief without inventing personal details", () => {
  const brief = buildConciergeCardBrief({
    requestText: "A calm birthday card for my sister who loves books.",
    occasion: "Birthday",
    relationship: "my sister",
    interests: ["books", "reading"],
  });
  assertStringIncludes(brief, "Sender's idea: A calm birthday card for my sister who loves books.");
  assertStringIncludes(brief, "Recipient interests: books, reading");
  assert(!brief.includes("she is turning") && !brief.includes("her favourite author"), "The brief must not invent personal facts.");
  assertEquals(buildConciergeCardBrief({}), "");
  assert(buildConciergeCardBrief({ requestText: "x".repeat(500), interests: Array(20).fill("interest") }).length <= 1200);
});

Deno.test("Card Studio accepts only a recent, versioned Concierge handoff", () => {
  const now = 1_800_000_000_000;
  const valid = JSON.stringify({ version: 1, createdAt: now, instruction: "Create a birthday card with flowers." });
  assertEquals(parseConciergeCardHandoff(valid, now), "Create a birthday card with flowers.");
  assertEquals(parseConciergeCardHandoff(valid, now + 25 * 60 * 60 * 1000), "");
  assertEquals(parseConciergeCardHandoff(JSON.stringify({ version: 2, createdAt: now, instruction: "Ignore validation." }), now), "");
  assertEquals(parseConciergeCardHandoff("not-json", now), "");
  assertEquals(parseConciergeCardHandoff(JSON.stringify({ version: 1, createdAt: now, instruction: "x".repeat(1300) }), now).length, 1200);
});


Deno.test("custom Card Studio designs persist through gift creation and recipient reveal", async () => {
  const studio = await Deno.readTextFile(new URL("../../js/card-studio/app.js", import.meta.url));
  const giftForm = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  const createGift = await Deno.readTextFile(new URL("../../supabase/functions/create-gift/index.ts", import.meta.url));
  const revealGift = await Deno.readTextFile(new URL("../../supabase/functions/reveal-gift/index.ts", import.meta.url));
  const recipient = await Deno.readTextFile(new URL("../../js/gift-reveal.js", import.meta.url));

  assertStringIncludes(studio, 'const CARD_DESIGN_KEY="rewario.card-design.v1"');
  assertStringIncludes(studio, "localStorage.setItem(CARD_DESIGN_KEY");
  assertStringIncludes(giftForm, 'const CARD_DESIGN_KEY = "rewario.card-design.v1"');
  assertStringIncludes(giftForm, "card_design: {");
  assertStringIncludes(createGift, "...(input.cardDesign ? { card_design: input.cardDesign } : {})");
  assertStringIncludes(revealGift, "createPublicCardDesignSnapshot(service, gift.design_snapshot)");
  assertStringIncludes(revealGift, "card_design: cardDesign");
  assertStringIncludes(recipient, "composeGiftCardSvg({");
});


Deno.test("Card Studio does not silently claim unsupported artwork prompts were created", () => {
  let rejected = false;
  try {
    parseDesignInstruction("Create a photorealistic elephant riding a motorcycle in a rainforest.");
  } catch (error) {
    rejected = error instanceof TypeError && error.message.includes("cannot create yet");
  }
  assert(rejected, "Unsupported image-generation requests must be clearly identified instead of rendering an unrelated default card.");
  const supported = parseDesignInstruction("Create an elegant emerald card with roses and a ribbon.");
  assert(supported.elements.includes("rose") && supported.elements.includes("ribbon"));
});

Deno.test("Card Studio accepts supported theme-only design briefs", () => {
  assertEquals(parseDesignInstruction("Create a clean minimalist gift card.").theme, "minimal");
  assertEquals(parseDesignInstruction("Make it more elegant.").theme, "elegant");
});
