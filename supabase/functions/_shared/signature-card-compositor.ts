/**
 * Rewario signature-card SVG compositor.
 *
 * Produces 600x840 portrait cover faces and a 1200x840 landscape inside spread.
 * Only trusted local artwork paths and bounded, sanitised text are emitted. Portrait bytes must already
 * be approved/sanitised and are accepted only as a bounded WebP data URI.
 */
import { renderCode128BBarcode } from "./code128.ts";

export type SignatureCardSide = "front" | "inside" | "back";

export interface SignatureCardDesign {
  theme: "romantic" | "birthday" | "corporate" | "celebration" | "minimal" | "elegant";
  palette: "champagne" | "burgundy" | "emerald" | "blush" | "ivory" | "midnight" | "crimson" | "lavender" | "ocean" | "onyx" | "sage";
  elements: Array<"rose" | "tulip" | "sunflower" | "lily" | "heart" | "ribbon" | "petals" | "stars" | "confetti" | "leaves" | "butterfly" | "balloons" | "cake" | "giftbox" | "crown" | "doves" | "music" | "geometric" | "clouds" | "moon" | "mountains" >;
  heartPlacement: "balanced" | "upper-left" | "upper-right" | "center";
  flowerPlacement?: "balanced" | "top" | "bottom" | "upper-left" | "upper-right" | "lower-left" | "lower-right";
  heartCount: number;
  roseCount: number;
  roseScale: number;
}

export interface SignatureCardRenderInput {
  side: SignatureCardSide;
  message?: string | null;
  dedication?: string | null;
  senderDisplayName?: string | null;
  recipientDisplayName?: string | null;
  giftCode?: string | null;
  giftValueLabel?: string | null;
  remainingValueLabel?: string | null;
  portraitDataUri?: string | null;
  portraitStyle?: "framed" | "circle" | "editorial";
  artworkBaseUrl?: string;
  artworkDataUri?: string;
  cardDesign?: SignatureCardDesign | null;
}

const WIDTH = 600;
const HEIGHT = 840;
const MAX_MESSAGE = 800;
const MAX_PORTRAIT_DATA_URI = 5_700_000;
const ARTWORK: Record<SignatureCardSide, string> = {
  front: "/assets/images/cards/rewario-signature-card.svg",
  inside: "/assets/images/cards/rewario-signature-card-inside.svg",
  back: "/assets/images/cards/rewario-signature-card-back.svg",
};


const DESIGN_PALETTES: Record<SignatureCardDesign["palette"], { ink: string; accent: string; rose: string; soft: string }> = {
  champagne: { ink: "#4A3928", accent: "#C99A3B", rose: "#B83B55", soft: "#F8EEDC" },
  burgundy: { ink: "#FFF4E8", accent: "#E5C17A", rose: "#F18A9B", soft: "#7A1B39" },
  emerald: { ink: "#F7F3E7", accent: "#E0C27B", rose: "#E68A9B", soft: "#0D5B3D" },
  blush: { ink: "#593C45", accent: "#B98273", rose: "#C65B78", soft: "#F8E5E8" },
  ivory: { ink: "#4A3928", accent: "#B88B43", rose: "#B84C61", soft: "#FFF9ED" },
  midnight: { ink: "#FFF6E7", accent: "#D7B66F", rose: "#D84A65", soft: "#343957" },
  crimson: { ink: "#FFF4E8", accent: "#E4C17A", rose: "#F07A88", soft: "#7A1B39" },
  lavender: { ink: "#40345C", accent: "#A58ACB", rose: "#A34D86", soft: "#FBF8FF" },
  ocean: { ink: "#173B53", accent: "#B58A4B", rose: "#B34C5C", soft: "#F5FBFE" },
  onyx: { ink: "#FFF4E2", accent: "#D6B66F", rose: "#C95B70", soft: "#34363A" },
  sage: { ink: "#2F4A3B", accent: "#B58A4B", rose: "#A84B5B", soft: "#F8FBF4" },
};
function composeDesignOrnaments(design: SignatureCardDesign | null | undefined, side: SignatureCardSide): string {
  if (!design) return "";
  const p = DESIGN_PALETTES[design.palette];
  if (!p) throw new Error("Unsupported card design palette.");
  if (!["romantic","birthday","corporate","celebration","minimal","elegant"].includes(design.theme) ||
      !Array.isArray(design.elements) || design.elements.length > 10 ||
      design.elements.some((item) => !["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"].includes(item)) ||
      !["balanced","upper-left","upper-right","center"].includes(design.heartPlacement) ||
      !["balanced","top","bottom","upper-left","upper-right","lower-left","lower-right"].includes(design.flowerPlacement ?? "balanced") ||
      !Number.isInteger(design.heartCount) || design.heartCount < 0 || design.heartCount > 8 ||
      !Number.isInteger(design.roseCount) || design.roseCount < 0 || design.roseCount > 8 ||
      !Number.isFinite(design.roseScale) || design.roseScale < .65 || design.roseScale > 1.8) {
    throw new Error("Unsupported card design choices.");
  }
  if (design.theme === "minimal") return `<rect x="24" y="24" width="552" height="792" rx="18" fill="none" stroke="${p.accent}" stroke-width="2" opacity=".8"/>`;
  const nodes: string[] = [];
  nodes.push(`<rect x="22" y="22" width="556" height="796" rx="20" fill="none" stroke="${p.accent}" stroke-width="2" opacity=".7"/>`);
  const heartSpots: Array<[number,number,number]> = design.heartPlacement === "upper-left"
    ? [[95,110,23],[145,150,16],[65,175,13],[190,105,13],[120,220,12],[210,180,11],[55,120,10],[165,230,10]]
    : design.heartPlacement === "upper-right"
    ? [[505,110,23],[455,150,16],[535,175,13],[410,105,13],[480,220,12],[390,180,11],[545,120,10],[435,230,10]]
    : design.heartPlacement === "center"
    ? [[300,250,25],[350,285,16],[250,290,15],[390,235,13],[210,220,12],[330,335,11],[270,195,10],[390,320,10]]
    : [[505,150,22],[95,690,18],[480,700,15],[115,230,13],[410,330,12],[190,560,14],[515,450,13],[80,500,12]];
  if (design.elements.includes("heart")) {
    for (let i=0;i<design.heartCount;i++){const [x,y,s]=heartSpots[i];nodes.push(`<path d="M ${x} ${y+s*.35} C ${x-s*1.5} ${y-s*.8}, ${x-s*2.2} ${y+s*.8}, ${x} ${y+s*1.7} C ${x+s*2.2} ${y+s*.8}, ${x+s*1.5} ${y-s*.8}, ${x} ${y+s*.35} Z" fill="${i%2?p.accent:p.rose}" opacity=".82"/>`);}
  }
  const flowerSpots = ({"balanced":[[95,130,1],[505,700,.82],[90,710,.72],[510,130,.72],[300,105,.68],[300,735,.68],[88,420,.65],[512,420,.65]],"top":[[95,115,1],[230,125,.9],[370,125,.9],[505,115,1],[145,205,.8],[455,205,.8],[250,220,.72],[350,220,.72]],"bottom":[[95,725,1],[230,715,.9],[370,715,.9],[505,725,1],[145,635,.8],[455,635,.8],[250,620,.72],[350,620,.72]],"upper-left":[[95,115,1],[175,150,.9],[110,235,.8],[220,245,.72],[300,110,.68],[80,320,.65],[180,340,.65],[270,205,.65]],"upper-right":[[505,115,1],[425,150,.9],[490,235,.8],[380,245,.72],[300,110,.68],[520,320,.65],[420,340,.65],[330,205,.65]],"lower-left":[[95,725,1],[175,690,.9],[110,605,.8],[220,595,.72],[300,730,.68],[80,520,.65],[180,500,.65],[270,635,.65]],"lower-right":[[505,725,1],[425,690,.9],[490,605,.8],[380,595,.72],[300,730,.68],[520,520,.65],[420,500,.65],[330,635,.65]]} as const)[design.flowerPlacement ?? "balanced"];
  if (design.elements.includes("rose")) {
    const spots = flowerSpots;
    for(let i=0;i<design.roseCount;i++){const [x,y,k]=spots[i],s=12*design.roseScale*k;nodes.push(`<g transform="translate(${x} ${y})"><circle r="${s}" fill="${p.rose}" opacity=".86"/><path d="M 0 -${s*.85} C ${s*.8} -${s*.4} ${s*.7} ${s*.5} 0 ${s*.45} C -${s*.7} ${s*.5} -${s*.8} -${s*.4} 0 -${s*.85}" fill="${p.soft}" opacity=".9"/><circle r="${s*.22}" fill="${p.accent}"/></g>`);}
  }
  if (design.elements.includes("tulip") || design.elements.includes("sunflower") || design.elements.includes("lily")) {
    const spots = flowerSpots;
    for (let i=0;i<design.roseCount;i++) {
      const [x,y,k] = spots[i], scale = design.roseScale*k;
      if (design.elements.includes("tulip")) nodes.push(`<g transform="translate(${x} ${y}) scale(${scale})"><path d="M0 12Q-12 45 -3 68M0 12Q14 42 5 68" fill="none" stroke="#397A58" stroke-width="5"/><path d="M-24 8Q-35 -20 -16 -29Q-6 -38 0 -18Q7 -39 19 -27Q35 -14 23 8Z" fill="${p.rose}" stroke="${p.accent}" stroke-width="2"/></g>`);
      if (design.elements.includes("sunflower")) nodes.push(`<g transform="translate(${x} ${y})"><circle r="20" fill="#70421F"/>${Array.from({length:12},(_,j)=>`<ellipse cx="0" cy="-28" rx="8" ry="18" transform="rotate(${j*30})" fill="#E6B84F" stroke="${p.accent}"/>`).join("")}</g>`);
      if (design.elements.includes("lily")) nodes.push(`<g transform="translate(${x} ${y}) scale(${scale})"><path d="M0 8Q-22 -32 -6 -48Q4 -28 0 8Q18 -42 31 -30Q31 -8 0 8Q40 -10 43 8Q25 28 0 8Q-30 35 -42 16Q-35 -5 0 8Z" fill="${p.soft}" stroke="${p.rose}" stroke-width="3"/><circle r="7" fill="${p.accent}"/></g>`);
    }
  }
  if (design.elements.includes("ribbon")) nodes.push(`<path d="M 22 64 Q 300 12 578 64" fill="none" stroke="${p.accent}" stroke-width="5" opacity=".9"/>`);
  if (design.elements.includes("petals")) nodes.push(`<g fill="${p.rose}" opacity=".65"><ellipse cx="72" cy="300" rx="7" ry="15" transform="rotate(-35 72 300)"/><ellipse cx="528" cy="540" rx="7" ry="15" transform="rotate(35 528 540)"/><ellipse cx="525" cy="290" rx="7" ry="15"/><ellipse cx="75" cy="555" rx="7" ry="15"/></g>`);
  if (design.elements.includes("stars") || design.elements.includes("confetti")) nodes.push(`<g fill="${p.accent}" opacity=".8"><path d="M300 70l4 11 11 4-11 4-4 11-4-11-11-4 11-4z"/><path d="M525 390l3 8 8 3-8 3-3 8-3-8-8-3 8-3z"/><circle cx="78" cy="390" r="4"/><circle cx="520" cy="620" r="4"/></g>`);
  if (design.elements.includes("leaves")) nodes.push(`<g fill="none" stroke="${p.accent}" stroke-width="3" opacity=".75"><path d="M55 620q20-45 55-55m-37 29q-2-20-18-25m28 12q18-18 33-14M545 230q-20 45-55 55m37-29q2 20 18 25m-28-12q-18 18-33 14"/></g>`);

  if (design.elements.includes("butterfly")) nodes.push(`<g transform="translate(300 390)" fill="${p.rose}" stroke="${p.accent}" stroke-width="3"><path d="M0 0C-65-65-75 5-8 12C-40 65-12 65 0 15C12 65 40 65 8 12C75 5 65-65 0 0Z"/></g>`);
  if (design.elements.includes("balloons")) nodes.push(`<g><ellipse cx="195" cy="300" rx="30" ry="40" fill="${p.rose}"/><ellipse cx="300" cy="265" rx="30" ry="40" fill="${p.accent}"/><ellipse cx="405" cy="300" rx="30" ry="40" fill="${p.rose}"/><path d="M195 340q-10 55 15 95m90-130q-5 65 0 130m105-95q10 55-15 95" fill="none" stroke="${p.ink}" stroke-width="2"/></g>`);
  if (design.elements.includes("cake")) nodes.push(`<g><rect x="218" y="390" width="164" height="100" rx="8" fill="${p.soft}" stroke="${p.accent}" stroke-width="4"/><path d="M210 390q90 28 180 0v-20q-90 28-180 0z" fill="${p.rose}"/><path d="M255 365v-38m45 38v-48m45 48v-38" stroke="${p.ink}" stroke-width="4"/></g>`);
  if (design.elements.includes("giftbox")) nodes.push(`<g transform="translate(300 430)"><rect x="-70" y="-35" width="140" height="105" rx="7" fill="${p.rose}" stroke="${p.accent}" stroke-width="4"/><path d="M0-35v105M-78-38h156v22h-156zM0-38C-70-100-90-35 0-25C90-35 70-100 0-38Z" fill="${p.accent}"/></g>`);
  if (design.elements.includes("crown")) nodes.push(`<path d="M205 360l32-75 63 52 63-52 32 75-18 65H223z" fill="${p.accent}" stroke="${p.rose}" stroke-width="4"/>`);
  if (design.elements.includes("doves")) nodes.push(`<g fill="${p.soft}" stroke="${p.accent}" stroke-width="3"><path d="M135 350q45-70 90 0q-35-18-42 25q-15-35-48-25m45-10l35-28-10 40"/></g>`);
  if (design.elements.includes("music")) nodes.push(`<g fill="${p.accent}" stroke="${p.accent}" stroke-width="5"><path d="M190 330v-55l35-8v55" fill="none"/><ellipse cx="186" cy="330" rx="11" ry="7"/><ellipse cx="221" cy="322" rx="11" ry="7"/></g>`);
  if (design.elements.includes("geometric")) nodes.push(`<g fill="none" stroke="${p.accent}" stroke-width="4"><circle cx="300" cy="420" r="90"/><path d="M300 320l100 100-100 100-100-100zM200 420h200M300 320v200"/></g>`);
  if (design.elements.includes("clouds")) nodes.push(`<g fill="${p.soft}" stroke="${p.accent}" stroke-width="3"><path d="M75 580q-25-35 10-52q20-42 55-8q38-22 55 20q35 5 18 40z"/></g>`);
  if (design.elements.includes("moon")) nodes.push(`<path d="M390 205a85 85 0 1 1-100 110a68 68 0 0 0 100-110z" fill="${p.accent}" stroke="${p.rose}" stroke-width="3"/>`);
  if (design.elements.includes("mountains")) nodes.push(`<path d="M35 660L190 430L270 535L365 380L565 660Z" fill="${p.soft}" stroke="${p.accent}" stroke-width="5"/><path d="M190 430l-35 52 42-13 25 24 48 42m95-155l-35 58 38-12 28 28 52 57" fill="none" stroke="${p.rose}" stroke-width="4"/>`);
  return nodes.join("");
}
function safeText(value: unknown, label: string, max: number): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value !== "string") throw new Error("Invalid card " + label + ".");
  const text = value.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (text.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
    throw new Error("Card " + label + " exceeds permitted content limits.");
  }
  return text;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function wrapMessage(value: string, maxChars = 42): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    if (!paragraph) { lines.push(""); continue; }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      if (word.length > maxChars) {
        if (line) { lines.push(line); line = ""; }
        for (let i = 0; i < word.length; i += maxChars) lines.push(word.slice(i, i + maxChars));
      } else if (!line) line = word;
      else if ((line + " " + word).length <= maxChars) line += " " + word;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
  }
  if (lines.length > 22) throw new Error("The message is too long to fit legibly on one Rewario card panel.");
  return lines;
}

function validatePortrait(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > MAX_PORTRAIT_DATA_URI ||
      !/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error("Card portrait must be a bounded, sanitised WebP data URI.");
  }
  return value;
}

function textNode(value: string, x: number, y: number, size: number, weight = "400"): string {
  return `<text x="${x}" y="${y}" text-anchor="middle" font-family="Georgia,serif" font-size="${size}" font-weight="${weight}" fill="#4A3928">${escapeXml(value)}</text>`;
}

export function composeSignatureCardSvg(input: SignatureCardRenderInput): string {
  if (!input || !["front", "inside", "back"].includes(input.side)) {
    throw new Error("Unsupported Rewario signature-card side.");
  }
  const sender = safeText(input.senderDisplayName, "sender name", 120);
  const recipient = safeText(input.recipientDisplayName, "recipient name", 120);
  const message = safeText(input.message, "message", MAX_MESSAGE);
  const dedication = safeText(input.dedication, "dedication", 240);
  const giftValue = safeText(input.giftValueLabel, "gift value", 80);
  const remaining = safeText(input.remainingValueLabel, "remaining value", 80);
  const portrait = validatePortrait(input.portraitDataUri);
  const style = input.portraitStyle ?? "framed";
  if (!["framed", "circle", "editorial"].includes(style)) throw new Error("Unsupported portrait presentation style.");

  const ornaments = input.cardDesign
    ? input.side === "inside"
      ? composeDesignOrnaments(input.cardDesign, input.side) +
        '<g transform="translate(600 0)">' + composeDesignOrnaments(input.cardDesign, input.side) + "</g>"
      : composeDesignOrnaments(input.cardDesign, input.side)
    : "";
  const nodes: string[] = [ornaments];
  if (input.side === "inside") {
    // The inside is a true two-panel landscape spread: recipient on the left,
    // sender's message and signature on the right.
    if (recipient) {
      nodes.push(textNode("A GIFT FOR", 300, 142, 14, "600"));
      nodes.push(textNode(recipient, 300, 184, 25, "600"));
    }
    if (portrait) {
      const clip = style === "circle"
        ? '<clipPath id="portraitClip"><circle cx="300" cy="310" r="82"/></clipPath>'
        : '<clipPath id="portraitClip"><rect x="215" y="225" width="170" height="170" rx="12"/></clipPath>';
      nodes.push(`<defs>${clip}</defs><image href="${portrait}" x="215" y="225" width="170" height="170" preserveAspectRatio="xMidYMid slice" clip-path="url(#portraitClip)"/>`);
      if (style !== "circle") nodes.push('<rect x="211" y="221" width="178" height="178" rx="14" fill="none" stroke="#C99A3B" stroke-width="2"/>');
    } else {
      nodes.push('<circle cx="300" cy="310" r="76" fill="#FFF9ED" fill-opacity=".62" stroke="#C99A3B" stroke-width="2"/>');
      nodes.push('<path d="M300 278 C275 255 254 290 300 332 C346 290 325 255 300 278Z" fill="#B88635" opacity=".8"/>');
    }
    if (dedication) {
      nodes.push(textNode("A PERSONAL DEDICATION", 300, 462, 13, "600"));
      const dedicationLines = wrapMessage(dedication, 34);
      if (dedicationLines.length > 8) throw new Error("The personal dedication is too long for the left card panel.");
      dedicationLines.forEach((line, index) => nodes.push(textNode(line, 300, 510 + index * 25, 17)));
    }

    nodes.push(textNode("A NOTE FROM THE HEART", 900, 142, 14, "600"));
    nodes.push('<path d="M735 174 H1065" stroke="#D4AF68" stroke-opacity=".7" stroke-width="1.5"/>');
    const lines = message ? wrapMessage(message, 38) : [];
    const lineHeight = lines.length > 18 ? 18 : lines.length > 12 ? 20 : lines.length > 8 ? 24 : 28;
    const fontSize = lines.length > 18 ? 14 : lines.length > 12 ? 15 : lines.length > 8 ? 17 : 19;
    const startY = 230;
    lines.forEach((line, index) => nodes.push(textNode(line, 900, startY + index * lineHeight, fontSize)));
    if (sender) {
      nodes.push(textNode("With love,", 900, 704, 14));
      nodes.push(textNode(sender, 900, 744, 21, "600"));
    }
  }else if (input.side === "front") {
    if (recipient) nodes.push(textNode("A gift for " + recipient, 300, 610, 21, "600"));
    if (giftValue) nodes.push(textNode(giftValue, 300, 660, 24, "600"));
    if (sender) nodes.push(textNode("From " + sender, 300, 710, 17));
  } else {
    const giftCode = safeText(input.giftCode, "giftCode", 32);
    if (!giftCode || !/^[\x20-\x7e]+$/.test(giftCode)) {
      throw new Error("A unique public gift reference is required for the card back.");
    }
    nodes.push(textNode("A PRIVATE THANK-YOU AWAITS", 300, 560, 15, "600"));
    nodes.push(renderCode128BBarcode(giftCode, { x: 90, y: 590, maxWidth: 420, height: 92, moduleWidth: 1 }));
    nodes.push(textNode("Scan this unique code to respond privately to the sender.", 300, 720, 12));
  }

  const canvasWidth = input.side === "inside" ? WIDTH * 2 : WIDTH;
  let artwork = ARTWORK[input.side];
  if (input.artworkDataUri) {
    if (input.artworkDataUri.length > 700_000 || !/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(input.artworkDataUri)) {
      throw new Error("The embedded signature-card artwork is invalid.");
    }
    artwork = input.artworkDataUri;
  } else if (input.artworkBaseUrl) {
    let origin: URL;
    try { origin = new URL(input.artworkBaseUrl); } catch { throw new Error("The card artwork origin is invalid."); }
    if (origin.protocol !== "https:" || origin.username || origin.password ||
        origin.pathname !== "/" || origin.search || origin.hash) {
      throw new Error("The card artwork origin must be a clean HTTPS origin.");
    }
    artwork = origin.origin + artwork;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${canvasWidth}" height="${HEIGHT}" viewBox="0 0 ${canvasWidth} ${HEIGHT}" role="img" aria-label="Rewario ${input.side} card ${input.side === "inside" ? "two-panel spread" : "face"}"><image href="${escapeXml(artwork)}" xlink:href="${escapeXml(artwork)}" width="${canvasWidth}" height="${HEIGHT}" preserveAspectRatio="none"/>${nodes.join("")}</svg>`;
}
