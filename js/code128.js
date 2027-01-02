// Code 128-B renderer for the recipient's private card-back view.
// The symbol patterns are the standard Code 128 table (MIT-compatible source data).
const BARS = [
  11011001100,11001101100,11001100110,10010011000,10010001100,
  10001001100,10011001000,10011000100,10001100100,11001001000,
  11001000100,11000100100,10110011100,10011011100,10011001110,
  10111001100,10011101100,10011100110,11001110010,11001011100,
  11001001110,11011100100,11001110100,11101101110,11101001100,
  11100101100,11100100110,11101100100,11100110100,11100110010,
  11011011000,11011000110,11000110110,10100011000,10001011000,
  10001000110,10110001000,10001101000,10001100010,11010001000,
  11000101000,11000100010,10110111000,10110001110,10001101110,
  10111011000,10111000110,10001110110,11101110110,11010001110,
  11000101110,11011101000,11011100010,11011101110,11101011000,
  11101000110,11100010110,11101101000,11101100010,11100011010,
  11101111010,11001000010,11110001010,10100110000,10100001100,
  10010110000,10010000110,10000101100,10000100110,10110010000,
  10110000100,10011010000,10011000010,10000110100,10000110010,
  11000010010,11001010000,11110111010,11000010100,10001111010,
  10100111100,10010111100,10010011110,10111100100,10011110100,
  10011110010,11110100100,11110010100,11110010010,11011011110,
  11011110110,11110110110,10101111000,10100011110,10001011110,
  10111101000,10111100010,11110101000,11110100010,10111011110,
  10111101110,11101011110,11110101110,11010000100,11010010000,
  11010011100,1100011101011,
];

export function encodeCode128B(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 32 || !/^[\x20-\x7e]+$/.test(value)) {
    throw new Error("Invalid Rewario gift reference.");
  }
  const values = [104, ...Array.from(value, (character) => character.charCodeAt(0) - 32)];
  const checksum = values.reduce((sum, code, index) => sum + code * (index === 0 ? 1 : index), 0) % 103;
  values.push(checksum, 106);
  const pattern = values.map((code) => String(BARS[code])).join("");
  if (pattern.length !== 11 * (values.length - 1) + 13) throw new Error("Invalid Code 128 symbol.");
  return { values, pattern };
}

export function renderCode128BBarcode(value, options = {}) {
  const { pattern } = encodeCode128B(value);
  const quiet = 10;
  const maxWidth = Number(options.maxWidth ?? 420);
  const moduleWidth = Math.min(Number(options.moduleWidth ?? 1), maxWidth / (pattern.length + quiet * 2));
  const height = Number(options.height ?? 92);
  const x = Number(options.x ?? 90);
  const y = Number(options.y ?? 590);
  if (![maxWidth,moduleWidth,height,x,y].every(Number.isFinite) || moduleWidth < .8 || height <= 0) {
    throw new Error("Gift barcode does not fit the card back.");
  }
  const width = (pattern.length + quiet * 2) * moduleWidth;
  let cursor = x + quiet * moduleWidth;
  let index = 0;
  let bars = "";
  while (index < pattern.length) {
    if (pattern[index] === "0") { cursor += moduleWidth; index++; continue; }
    let run = 0;
    while (index < pattern.length && pattern[index] === "1") { run++; index++; }
    bars += `<rect x="${cursor.toFixed(2)}" y="${y.toFixed(2)}" width="${(run * moduleWidth).toFixed(2)}" height="${height.toFixed(2)}" fill="#2D1B20"/>`;
    cursor += run * moduleWidth;
  }
  return `<g role="img" aria-label="Unique Rewario gift code barcode"><rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${width.toFixed(2)}" height="${height.toFixed(2)}" fill="#FFFDF8"/>${bars}</g>`;
}
