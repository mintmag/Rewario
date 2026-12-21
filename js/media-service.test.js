import {
  getGiftMediaUploadStatus,
  uploadGiftMediaRecording,
  validateGiftMediaRecording
} from "./services/media.service.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
Deno.test("gift media upload remains disabled while local recording is available", () => {
  const status = getGiftMediaUploadStatus();
  assertEquals(status.enabled, false);
  assertEquals(status.status, "awaiting_secure_storage");
  assertEquals(status.maxBytes, 25 * 1024 * 1024);
});
Deno.test("media recording validation accepts supported audio and video formats", () => {
  const audio = validateGiftMediaRecording(new Blob(["voice"], { type: "audio/webm" }));
  const video = validateGiftMediaRecording(new Blob(["video"], { type: "video/mp4" }));
  assertEquals(audio.mediaType, "audio/webm");
  assertEquals(video.mediaType, "video/mp4");
});
Deno.test("media recording validation rejects empty and unsupported files", () => {
  try { validateGiftMediaRecording(new Blob([], { type: "audio/webm" })); throw new Error("Expected empty recording rejection."); }
  catch (error) { if (!(error instanceof TypeError)) throw error; }
  try { validateGiftMediaRecording(new Blob(["x"], { type: "application/octet-stream" })); throw new Error("Expected media type rejection."); }
  catch (error) { if (!(error instanceof TypeError)) throw error; }
});
Deno.test("gift media upload never pretends a recording was stored", async () => {
  try {
    await uploadGiftMediaRecording(new Blob(["voice"], { type: "audio/webm" }));
  } catch (error) {
    assertEquals(error.code, "GIFT_MEDIA_STORAGE_NOT_CONFIGURED");
    assertEquals(error.status, "unavailable");
    return;
  }
  throw new Error("Gift media upload must remain unavailable.");
});
