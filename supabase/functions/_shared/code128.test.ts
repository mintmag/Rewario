import { encodeCode128B, renderCode128BBarcode } from "./code128.ts";

Deno.test("Code 128-B encodes the reference with the standard weighted modulo-103 check character", () => {
  const encoded = encodeCode128B("AB");
  if (encoded.values.join(",") !== "104,33,34,102,106") {
    throw new Error("The Code 128-B symbol values or checksum are incorrect.");
  }
  if (encoded.pattern.length !== 57 || !encoded.pattern.startsWith("11010010000") ||
      !encoded.pattern.endsWith("1100011101011")) {
    throw new Error("The Code 128-B start, data or stop pattern is invalid.");
  }
});

Deno.test("Code 128 barcode renders quiet zones and machine-readable bars without printing the raw reference", () => {
  const svg = renderCode128BBarcode("RW-SUR-2027-ABC123", {
    x: 90, y: 590, maxWidth: 420, height: 92, moduleWidth: 1,
  });
  if (!svg.includes('aria-label="Unique Rewario gift code barcode"') ||
      !svg.includes('fill="#FFFDF8"') || !svg.includes('fill="#2D1B20"') ||
      svg.includes("RW-SUR-2027-ABC123")) {
    throw new Error("The barcode is not a private, high-contrast machine-readable mark.");
  }
});

Deno.test("Code 128 rejects unsupported, empty and overlong gift references", () => {
  for (const value of ["", "x".repeat(33), "RW-💛-123"]) {
    let rejected = false;
    try { encodeCode128B(value); } catch { rejected = true; }
    if (!rejected) throw new Error("Unsupported gift reference was accepted.");
  }
});
