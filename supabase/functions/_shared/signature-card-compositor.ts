/**
 * Rewario signature-card SVG compositor.
 *
 * Produces a single 600x840 (5:7) portrait SVG. Only trusted local artwork
 * paths and bounded, sanitised text are emitted. Portrait bytes must already
 * be approved/sanitised and are accepted only as a bounded WebP data URI.
 */
export type SignatureCardSide = "front" | "inside" | "back";

export interface SignatureCardRenderInput {
  side: SignatureCardSide;
  message?: string | null;
  senderDisplayName?: string | null;
  recipientDisplayName?: string | null;
  giftValueLabel?: string | null;
  remainingValueLabel?: string | null;
  portraitDataUri?: string | null;
  portraitStyle?: "framed" | "circle" | "editorial";
  artworkBaseUrl?: string;
  artworkDataUri?: string;
  designName?: string | null;
  theme?: Record<string, unknown> | null;
  corporateLogoDataUri?: string | null;
  corporateName?: string | null;
}

const WIDTH = 600;
const HEIGHT = 840;
const MAX_MESSAGE = 5000;
const MAX_PORTRAIT_DATA_URI = 5_700_000;
const ARTWORK: Record<SignatureCardSide, string> = {
  front: "/assets/images/cards/rewario-signature-card.svg",
  inside: "/assets/images/cards/rewario-signature-card-inside.svg",
  back: "/assets/images/cards/rewario-signature-card-back.svg",
};

function safeText(value: unknown, label: string, max: number): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value !== "string") throw new Error("Invalid card " + label + ".");
  const text = value.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (text.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
    throw new Error("Card " + label + " exceeds permitted content limits.");
  }
  return text;
}

function safeCorporateLogoDataUri(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 2_800_000 ||
      !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error("Invalid approved corporate card logo.");
  }
  return value;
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
  if (lines.length > 18) throw new Error("The message is too long to fit legibly on one Rewario card panel.");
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
  const giftValue = safeText(input.giftValueLabel, "gift value", 80);
  const remaining = safeText(input.remainingValueLabel, "remaining value", 80);
  const portrait = validatePortrait(input.portraitDataUri);
  const style = input.portraitStyle ?? "framed";
  if (!["framed", "circle", "editorial"].includes(style)) throw new Error("Unsupported portrait presentation style.");

  const nodes: string[] = [];
  if (input.side === "inside") {
    if (recipient) nodes.push(textNode("For " + recipient, 300, 150, 21, "600"));
    if (portrait) {
      const clip = style === "circle"
        ? '<clipPath id="portraitClip"><circle cx="300" cy="270" r="78"/></clipPath>'
        : '<clipPath id="portraitClip"><rect x="215" y="185" width="170" height="170" rx="12"/></clipPath>';
      nodes.push(`<defs>${clip}</defs><image href="${portrait}" x="215" y="185" width="170" height="170" preserveAspectRatio="xMidYMid slice" clip-path="url(#portraitClip)"/>`);
      if (style !== "circle") nodes.push('<rect x="211" y="181" width="178" height="178" rx="14" fill="none" stroke="#C99A3B" stroke-width="2"/>');
    }
    const lines = wrapMessage(message);
    const startY = portrait ? 390 : 205;
    const lineHeight = lines.length > 14 ? 20 : lines.length > 10 ? 23 : 28;
    const fontSize = lines.length > 14 ? 15 : lines.length > 10 ? 17 : 19;
    lines.forEach((line, index) => nodes.push(textNode(line, 300, startY + index * lineHeight, fontSize)));
    if (sender) nodes.push(textNode("With love, " + sender, 300, Math.min(775, startY + lines.length * lineHeight + 48), 17));
  } else if (input.side === "front") {
    if (recipient) nodes.push(textNode("A gift for " + recipient, 300, 610, 21, "600"));
    if (giftValue) nodes.push(textNode(giftValue, 300, 660, 24, "600"));
    if (sender) nodes.push(textNode("From " + sender, 300, 710, 17));
  } else {
    if (remaining) nodes.push(textNode("Available value: " + remaining, 300, 590, 18));
    nodes.push(textNode("Thoughtfully given. Freely chosen.", 300, 635, 15));
  }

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
  const theme = input.theme ?? {};
  const safeColour = (value: unknown, fallback: string) =>
    typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  const accent = safeColour(theme.accent, "#D4AF68");
  const themeName = safeText(input.designName, "design name", 120);
  const frame = '<rect x="18" y="18" width="564" height="804" rx="22" fill="none" stroke="' + accent + '" stroke-width="2" opacity=".75"/>' +
    '<path d="M48 72 H552 M48 768 H552" stroke="' + accent + '" stroke-width="1.5" opacity=".7"/>';
  const ornament = theme.ornament === "botanical"
    ? '<path d="M72 150 C120 90 155 130 130 190 C105 250 65 230 72 150 M528 690 C480 750 445 710 470 650 C495 590 535 610 528 690" fill="none" stroke="' + accent + '" stroke-width="3" opacity=".55"/>'
    : theme.ornament === "starburst"
      ? '<path d="M300 75 L315 115 L355 130 L315 145 L300 185 L285 145 L245 130 L285 115 Z" fill="' + accent + '" opacity=".5"/>'
      : theme.ornament === "ribbon"
        ? '<path d="M70 210 Q300 150 530 210 M70 630 Q300 690 530 630" fill="none" stroke="' + accent + '" stroke-width="5" opacity=".4"/>'
        : '<path d="M85 115 L515 115 M85 725 L515 725" stroke="' + accent + '" stroke-width="2" opacity=".45"/>';
  const designCaption = themeName && !input.corporateLogoDataUri ? textNode(themeName, 300, 105, 12, "600") : "";
  const corporateLogo = input.side === "front" && input.corporateLogoDataUri
    ? '<image href="' + escapeXml(safeCorporateLogoDataUri(input.corporateLogoDataUri)) + '" x="235" y="92" width="130" height="72" preserveAspectRatio="xMidYMid meet"/>'
    : "";
  const corporateName = input.side === "front" && input.corporateName
    ? textNode(safeText(input.corporateName, "corporate name", 100), 300, 188, 17, "600")
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="Rewario ${input.side} portrait gift card"><image href="${escapeXml(artwork)}" xlink:href="${escapeXml(artwork)}" width="${WIDTH}" height="${HEIGHT}" preserveAspectRatio="none"/><g>${frame}${ornament}</g>${corporateLogo}${corporateName}${input.side === "front" ? designCaption : ""}${nodes.join("")}</svg>`;
}
