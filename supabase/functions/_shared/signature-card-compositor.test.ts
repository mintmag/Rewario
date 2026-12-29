import { composeSignatureCardSvg } from "./signature-card-compositor.ts";

Deno.test("signature compositor returns one 600x840 portrait card with selected brand artwork", () => {
  const svg = composeSignatureCardSvg({ side: "inside", message: "Hello\nfrom Rewario", senderDisplayName: "A sender" });
  if (!svg.includes('viewBox="0 0 600 840"') || !svg.includes("rewario-signature-card-inside.svg")) {
    throw new Error("The composed card lost the approved 5:7 artwork.");
  }
  if (!svg.includes("Hello") || !svg.includes("from Rewario") || !svg.includes("A sender")) {
    throw new Error("The message or sender identity was not composed.");
  }
});

Deno.test("signature compositor XML-escapes user content and normalises line endings", () => {
  const svg = composeSignatureCardSvg({ side: "inside", message: "Hello <script> & goodbye\r\nSecond line" });
  if (!svg.includes("Hello &lt;script&gt; &amp; goodbye") || !svg.includes("Second line") ||
      svg.includes("<script>")) throw new Error("Untrusted message content was not safely escaped.");
});

Deno.test("signature compositor rejects invalid side, control characters and oversized text", () => {
  const invalid = [
    () => composeSignatureCardSvg({ side: "outside" as "front" }),
    () => composeSignatureCardSvg({ side: "inside", message: "bad\u0000text" }),
    () => composeSignatureCardSvg({ side: "inside", message: "x".repeat(5001) }),
    () => composeSignatureCardSvg({ side: "inside", message: "long ".repeat(400) }),
  ];
  for (const run of invalid) {
    let rejected = false;
    try { run(); } catch { rejected = true; }
    if (!rejected) throw new Error("Invalid card input was accepted.");
  }
});

Deno.test("signature compositor accepts only bounded WebP data URIs for portraits", () => {
  const good = composeSignatureCardSvg({
    side: "inside",
    portraitDataUri: "data:image/webp;base64,UklGRg==",
    portraitStyle: "circle",
    message: "A beautiful moment.",
  });
  if (!good.includes('clipPath id="portraitClip"') || !good.includes("data:image/webp;base64")) {
    throw new Error("Approved WebP portrait was not composed.");
  }
  for (const portraitDataUri of [
    "https://example.com/photo.webp",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/webp;base64,<script>",
  ]) {
    let rejected = false;
    try { composeSignatureCardSvg({ side: "inside", portraitDataUri }); } catch { rejected = true; }
    if (!rejected) throw new Error("Unsafe portrait source was accepted.");
  }
});


Deno.test("signature compositor resolves artwork only against a clean trusted HTTPS origin", () => {
  const svg = composeSignatureCardSvg({ side: "front", artworkBaseUrl: "https://rewario.example" });
  if (!svg.includes('href="https://rewario.example/assets/images/cards/rewario-signature-card.svg"')) {
    throw new Error("The card artwork was not resolved against the configured origin.");
  }
  for (const artworkBaseUrl of [
    "http://rewario.example",
    "https://user:pass@rewario.example",
    "https://rewario.example/path",
    "https://rewario.example/?redirect=evil",
  ]) {
    let rejected = false;
    try { composeSignatureCardSvg({ side: "front", artworkBaseUrl }); } catch { rejected = true; }
    if (!rejected) throw new Error("An unsafe artwork origin was accepted.");
  }
});


Deno.test("signature compositor embeds bounded SVG artwork for self-contained output", () => {
  const artwork = "data:image/svg+xml;base64,PHN2Zy8+";
  const svg = composeSignatureCardSvg({ side: "front", artworkDataUri: artwork });
  if (!svg.includes('href="' + artwork + '"')) throw new Error("The embedded approved artwork was not included.");
  for (const artworkDataUri of [
    "https://example.com/card.svg",
    "data:image/svg+xml;base64,<script>",
    "data:image/png;base64,AAAA",
    "data:image/svg+xml;base64," + "A".repeat(700001),
  ]) {
    let rejected = false;
    try { composeSignatureCardSvg({ side: "front", artworkDataUri }); } catch { rejected = true; }
    if (!rejected) throw new Error("An unsafe embedded artwork source was accepted.");
  }
});

Deno.test("signature card back includes the private Surprise Thank You access link", () => {
  const url = "https://rewario.vercel.app/recipient/thank-you.html?ref=RWTH0123456789ABCDEF&token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
  const svg = composeSignatureCardSvg({ side: "back", thankYouUrl: url });
  if (!svg.includes("A little thank-you? Visit:") || !svg.includes("thank-you.html") || !svg.includes("abcdefghijklmnopqrstuvwxyz")) {
    throw new Error("The physical card back is missing its guest Thank You access link.");
  }
  const escaped = composeSignatureCardSvg({ side: "back", thankYouUrl: "https://rewario.example/?a=1&b=2" });
  if (!escaped.includes("&amp;") || escaped.includes('a=1&b=2')) {
    throw new Error("The Thank You URL was not safely escaped in SVG artwork.");
  }
});
