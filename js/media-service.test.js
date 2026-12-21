import {
  getGiftMediaUploadStatus,
  uploadGiftMediaRecording,
  validateGiftMediaRecording
} from "./services/media.service.js";

function assertEquals(actual, expected) {
  if (actual !== expected) throw new Error("Expected " + String(expected) + ", received " + String(actual));
}
function assertThrows(callback, message) {
  try { callback(); } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
  throw new Error(message || "Expected a TypeError.");
}
Deno.test("gift media uses private object storage rather than database blobs", () => {
  const status = getGiftMediaUploadStatus();
  assertEquals(status.enabled, true);
  assertEquals(status.status, "private_storage_upload");
  assertEquals(status.maxAudioBytes, 25 * 1024 * 1024);
  assertEquals(status.maxVideoBytes, 100 * 1024 * 1024);
});
Deno.test("media validation accepts supported audio and video recordings", () => {
  const audio = validateGiftMediaRecording(new Blob(["voice"], { type: "audio/webm" }));
  const video = validateGiftMediaRecording(new Blob(["video"], { type: "video/mp4" }));
  assertEquals(audio.mediaType, "audio");
  assertEquals(audio.mimeType, "audio/webm");
  assertEquals(video.mediaType, "video");
  assertEquals(video.mimeType, "video/mp4");
});
Deno.test("media validation rejects empty and unsupported files", () => {
  assertThrows(() => validateGiftMediaRecording(new Blob([], { type: "audio/webm" })));
  assertThrows(() => validateGiftMediaRecording(new Blob(["x"], { type: "application/octet-stream" })));
});
Deno.test("audio and video use separate size limits", () => {
  const audio = new Blob([new Uint8Array(25 * 1024 * 1024 + 1)], { type: "audio/webm" });
  const video = new Blob([new Uint8Array(100 * 1024 * 1024 + 1)], { type: "video/mp4" });
  assertThrows(() => validateGiftMediaRecording(audio), "Audio limit must be enforced.");
  assertThrows(() => validateGiftMediaRecording(video), "Video limit must be enforced.");
});
Deno.test("media upload requires a gift reference and explicit sharing consent", async () => {
  const blob = new Blob(["voice"], { type: "audio/webm" });
  try {
    await uploadGiftMediaRecording(blob, "", { sharingConsent: true });
  } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
  throw new Error("A gift reference must be required before media upload.");
});
