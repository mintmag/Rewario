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
  if (!svg.includes("For Amara") || !svg.includes("May this new year bring you joy.") ||
      !svg.includes("With love, Chidi") || !svg.includes("data:image/webp;base64")) {
    throw new Error("The inside card must feature the recipient portrait, recipient name, sender message and sender signature.");
  }
});
