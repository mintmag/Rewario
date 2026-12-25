import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { inspectRecipientPortraitBytes } from "./recipient-portrait.ts";

Deno.test("accepts a PNG with valid signature and bounded dimensions", () => {
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,64,0,0,1,64]);
  const result = inspectRecipientPortraitBytes(png, "image/png");
  assertEquals(result.width, 320);
  assertEquals(result.height, 320);
  assertEquals(result.mimeType, "image/png");
});

Deno.test("rejects files whose declared MIME type does not match content", () => {
  const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,64,0,0,1,64]);
  assertThrows(() => inspectRecipientPortraitBytes(png, "image/jpeg"));
});

Deno.test("rejects files that are not a supported image signature", () => {
  assertThrows(() => inspectRecipientPortraitBytes(new Uint8Array(64), "image/png"));
});

Deno.test("rejects images that exceed the upload limit", () => {
  assertThrows(() => inspectRecipientPortraitBytes(new Uint8Array(8 * 1024 * 1024 + 1), "image/png"));
});
