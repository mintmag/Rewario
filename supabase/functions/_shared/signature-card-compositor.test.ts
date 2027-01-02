import { composeSignatureCardSvg } from "./signature-card-compositor.ts";

Deno.test("signature compositor returns a 1200x840 two-panel inside spread", () => {
  const svg = composeSignatureCardSvg({
    side: "inside",
    message: "Hello\\nfrom Rewario",
    dedication: "You make every day brighter.",
    senderDisplayName: "A sender",
    recipientDisplayName: "A recipient",
  });
  if (!svg.includes('viewBox="0 0 1200 840"') || !svg.includes("rewario-signature-card-inside.svg")) {
    throw new Error("The composed inside card lost its landscape two-panel artwork.");
  }
  if (!svg.includes('x="300"') || !svg.includes('x="900"') ||
      !svg.includes("A PERSONAL DEDICATION") || !svg.includes("A NOTE FROM THE HEART") ||
      !svg.includes("A recipient") || !svg.includes("Hello") || !svg.includes("from Rewario") || !svg.includes("A sender")) {
    throw new Error("The recipient-left and sender-right card panels were not composed.");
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

Deno.test("signature compositor renders validated Card Studio artwork on the approved card base", () => {
  const svg = composeSignatureCardSvg({
    side: "front",
    recipientDisplayName: "Ada",
    cardDesign: {
      theme: "romantic", palette: "crimson", elements: ["rose","heart","ribbon"],
      heartPlacement: "upper-right", heartCount: 3, roseCount: 2, roseScale: 1.1,
    },
  });
  if (!svg.includes("#F07A88") || !svg.includes("A gift for Ada") || !svg.includes("viewBox=\"0 0 600 840\"")) {
    throw new Error("The approved card design was not rendered on the branded card.");
  }
  let rejected = false;
  try {
    composeSignatureCardSvg({ side: "front", cardDesign: {
      theme: "romantic", palette: "javascript", elements: ["rose"],
      heartPlacement: "center", heartCount: 1, roseCount: 1, roseScale: 1,
    } as never });
  } catch { rejected = true; }
  if (!rejected) throw new Error("An unsupported palette must be rejected.");
});


Deno.test("signature compositor positions flowers independently from hearts", () => {
  const svg = composeSignatureCardSvg({
    side: "front",
    cardDesign: {
      theme: "romantic", palette: "crimson", elements: ["rose","heart"],
      heartPlacement: "upper-right", flowerPlacement: "lower-left",
      heartCount: 2, roseCount: 2, roseScale: 1,
    },
  });
  if (!svg.includes("translate(95 725)") || !svg.includes("M 505 118.05")) {
    throw new Error("Flower and heart positions were not independently composed.");
  }
});

Deno.test("signature compositor renders non-floral decorative motifs",()=>{const svg=composeSignatureCardSvg({side:"front",cardDesign:{theme:"celebration",palette:"champagne",elements:["butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon"],heartPlacement:"balanced",flowerPlacement:"balanced",heartCount:0,roseCount:0,roseScale:1}});for(const x of ["translate(300 390)","<ellipse cx=\"195\"","<rect x=\"218\"","circle cx=\"300\""])if(!svg.includes(x))throw new Error("Motif missing: "+x);});

Deno.test("signature compositor renders mountain landscape artwork",()=>{const svg=composeSignatureCardSvg({side:"front",cardDesign:{theme:"celebration",palette:"ocean",elements:["mountains","clouds","moon"],heartPlacement:"balanced",flowerPlacement:"balanced",heartCount:0,roseCount:0,roseScale:1}});if(!svg.includes("L190 430"))throw new Error("Mountain artwork missing");});


Deno.test("inside signature-card portrait is the recipient portrait, with sender message and signature", () => {
  const svg = composeSignatureCardSvg({
    side: "inside",
    recipientDisplayName: "Amara",
    senderDisplayName: "Chidi",
    message: "May this new year bring you joy.",
    portraitDataUri: "data:image/webp;base64,UklGRg==",
  });
  if (!svg.includes("A GIFT FOR") || !svg.includes("Amara") || !svg.includes("A NOTE FROM THE HEART") ||
      !svg.includes("May this new year bring you joy.") || !svg.includes("With love,") ||
      !svg.includes("Chidi") || !svg.includes("data:image/webp;base64")) {
    throw new Error("The inside card must feature the recipient portrait, recipient name, sender message and sender signature.");
  }
});


Deno.test("signature compositor places the approved recipient portrait on the left panel", () => {
  const svg = composeSignatureCardSvg({
    side: "inside",
    portraitDataUri: "data:image/webp;base64,UklGRg==",
    portraitStyle: "circle",
    recipientDisplayName: "Mira",
    message: "A message for the right panel.",
  });
  if (!svg.includes('circle cx="300" cy="310" r="82"') ||
      !svg.includes('x="215" y="225" width="170" height="170"') ||
      !svg.includes("A message for the right panel.")) {
    throw new Error("The recipient portrait or sender message is not in the expected spread panel.");
  }
});

Deno.test("signature compositor rejects a dedication that cannot fit the left panel", () => {
  let rejected = false;
  try {
    composeSignatureCardSvg({ side: "inside", dedication: "A dedication. ".repeat(100) });
  } catch { rejected = true; }
  if (!rejected) throw new Error("An oversized dedication was accepted.");
});


Deno.test("signature compositor rejects sender messages beyond the print-safe character limit", () => {
  let rejected = false;
  try {
    composeSignatureCardSvg({ side: "inside", message: "x".repeat(801) });
  } catch { rejected = true; }
  if (!rejected) throw new Error("An overlong message was accepted for print composition.");
});


Deno.test("signature card back requires a unique public gift code and renders a genuine Code 128 barcode", () => {
  const svg = composeSignatureCardSvg({ side: "back", giftCode: "RW-SUR-2027-ABC123" });
  if (!svg.includes("A PRIVATE THANK-YOU AWAITS") ||
      !svg.includes('aria-label="Unique Rewario gift code barcode"') ||
      svg.includes("RW-SUR-2027-ABC123")) {
    throw new Error("The card back must carry a machine-readable private gift code without printing the raw reference.");
  }
  let rejected = false;
  try { composeSignatureCardSvg({ side: "back" }); } catch { rejected = true; }
  if (!rejected) throw new Error("A card back without a unique gift reference was accepted.");
});
