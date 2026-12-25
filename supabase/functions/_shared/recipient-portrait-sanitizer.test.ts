import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Image } from "jsr:@matmen/imagescript@4.4.2";
import { sanitizeRecipientPortrait } from "./recipient-portrait-sanitizer.ts";

Deno.test("sanitises a valid still PNG into a metadata-free WebP derivative", async () => {
  const image = new Image(320, 320).fill(0x8b1734ff);
  const source = await image.encodePNG();
  const result = await sanitizeRecipientPortrait(source, "image/png");
  assertEquals(result.mimeType, "image/webp");
  assertEquals(result.width, 320);
  assertEquals(result.height, 320);
  assertEquals(result.sourceWidth, 320);
  assertEquals(result.sourceHeight, 320);
  assertEquals(result.bytes[0], 0x52); // RIFF
  assertEquals(result.bytes[8], 0x57); // WEBP
  assertEquals(result.checksumSha256.length, 64);
});

Deno.test("rejects an invalid image signature before decoding", async () => {
  let rejected = false;
  try {
    await sanitizeRecipientPortrait(new Uint8Array(64), "image/png");
  } catch {
    rejected = true;
  }
  assertEquals(rejected, true);
});

Deno.test("rejects a MIME type that does not match the source bytes", async () => {
  const source = await new Image(320, 320).encodePNG();
  let rejected = false;
  try {
    await sanitizeRecipientPortrait(source, "image/jpeg");
  } catch {
    rejected = true;
  }
  assertEquals(rejected, true);
});
