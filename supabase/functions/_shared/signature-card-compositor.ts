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
  thankYouUrl?: string | null;
  portraitDataUri?: string | null;
  portraitStyle?: "framed" | "circle" | "editorial";
  artworkBaseUrl?: string;
  artworkDataUri?: string;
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
  const thankYouUrl = safeText(input.thankYouUrl, "thank-you link", 240);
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
    if (thankYouUrl) {
      nodes.push(textNode("A little thank-you? Visit:", 300, 690, 14, "600"));
      const printedLink = thankYouUrl.replace(/^https:\/\//, "");
      const queryIndex = printedLink.indexOf("?");
      const linkBase = queryIndex >= 0 ? printedLink.slice(0, queryIndex) : printedLink;
      const linkQuery = queryIndex >= 0 ? printedLink.slice(queryIndex) : "";
      const linkLines = [linkBase, ...(linkQuery ? wrapMessage(linkQuery, 46) : [])];
      if (linkLines.length > 4 || linkBase.length > 46) throw new Error("The Thank You access link is too long for the card back.");
      linkLines.forEach((line, index) => {
        nodes.push(`<text x="300" y="${714 + index * 16}" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" fill="#4A3928">${escapeXml(line)}</text>`);
      });
    }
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
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="Rewario ${input.side} portrait gift card"><image href="${escapeXml(artwork)}" xlink:href="${escapeXml(artwork)}" width="${WIDTH}" height="${HEIGHT}" preserveAspectRatio="none"/>${nodes.join("")}</svg>`;
}
