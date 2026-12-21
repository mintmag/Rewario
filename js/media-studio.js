import { getGiftMediaUploadStatus } from "./services/media.service.js";

const kind = document.querySelector("#gift-media-kind");
const startButton = document.querySelector("#gift-media-start");
const stopButton = document.querySelector("#gift-media-stop");
const discardButton = document.querySelector("#gift-media-discard");
const status = document.querySelector("#gift-media-status");
const audioPreview = document.querySelector("#gift-media-audio-preview");
const videoPreview = document.querySelector("#gift-media-video-preview");
const downloadLink = document.querySelector("#gift-media-download");

let recorder = null;
let stream = null;
let chunks = [];
let recordingUrl = null;
let recordingTimer = null;
let discardAfterStop = false;

function announce(message, state = "info") {
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = state;
}
function stopTracks() {
  if (!stream) return;
  stream.getTracks().forEach((track) => track.stop());
  stream = null;
}
function clearPreview() {
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = null;
  audioPreview?.removeAttribute("src");
  videoPreview?.removeAttribute("src");
  if (audioPreview) { audioPreview.hidden = true; audioPreview.load(); }
  if (videoPreview) { videoPreview.hidden = true; videoPreview.load(); }
  if (downloadLink) { downloadLink.hidden = true; downloadLink.removeAttribute("href"); }
  if (discardButton) discardButton.disabled = true;
}
function finishRecording() {
  if (recordingTimer) globalThis.clearTimeout(recordingTimer);
  recordingTimer = null;
  stopTracks();
  if (discardAfterStop) {
    discardAfterStop = false;
    chunks = [];
    recorder = null;
    clearPreview();
    startButton.disabled = false;
    stopButton.disabled = true;
    kind.disabled = false;
    announce("The local recording has been discarded.");
    return;
  }
  const type = recorder?.mimeType || chunks[0]?.type || "";
  const blob = new Blob(chunks, { type });
  chunks = [];
  recorder = null;
  if (!blob.size || blob.size > getGiftMediaUploadStatus().maxBytes) {
    clearPreview();
    announce(blob.size ? "Recording exceeds 25 MB. Please record a shorter message." : "No recording data was captured. Please try again.", "error");
  } else {
    recordingUrl = URL.createObjectURL(blob);
    const isVideo = kind?.value === "video";
    const preview = isVideo ? videoPreview : audioPreview;
    if (preview) { preview.src = recordingUrl; preview.hidden = false; preview.load(); }
    if (downloadLink) {
      downloadLink.href = recordingUrl;
      const extension = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
      downloadLink.download = (isVideo ? "rewario-gift-video." : "rewario-gift-voice.") + extension;
      downloadLink.hidden = false;
    }
    if (discardButton) discardButton.disabled = false;
    announce("Recording ready for local preview or download. It has not been uploaded or attached to your gift.", "success");
  }
  startButton.disabled = false;
  stopButton.disabled = true;
  kind.disabled = false;
}
async function beginRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    announce("This browser does not support voice/video recording. You can still write a message.", "error");
    return;
  }
  clearPreview();
  chunks = [];
  startButton.disabled = true;
  stopButton.disabled = true;
  kind.disabled = true;
  announce("Requesting permission to use your " + (kind.value === "video" ? "camera and microphone" : "microphone") + "…");
  try {
    const video = kind.value === "video"
      ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }
      : false;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
    const candidates = kind.value === "video"
      ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      : ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    const mimeType = candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
    recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data?.size) chunks.push(event.data);
    });
    recorder.addEventListener("stop", finishRecording, { once: true });
    recorder.addEventListener("error", () => {
      stopTracks();
      recorder = null;
      startButton.disabled = false;
      stopButton.disabled = true;
      kind.disabled = false;
      announce("The browser could not complete this recording. Please try again.", "error");
    }, { once: true });
    recorder.start(1000);
    stopButton.disabled = false;
    announce("Recording in progress. It will stop automatically after 60 seconds.");
    recordingTimer = globalThis.setTimeout(() => {
      if (recorder?.state === "recording") recorder.stop();
    }, 60000);
  } catch (error) {
    stopTracks();
    recorder = null;
    startButton.disabled = false;
    stopButton.disabled = true;
    kind.disabled = false;
    const denied = error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError";
    announce(denied
      ? "Camera or microphone permission was not granted. You can continue with a written message."
      : "Recording could not start on this device. You can continue with a written message.", "error");
  }
}
function stopRecording() {
  if (recorder?.state !== "recording") return;
  stopButton.disabled = true;
  announce("Finishing your recording…");
  recorder.stop();
}
function discardRecording() {
  if (recorder?.state === "recording") {
    discardAfterStop = true;
    recorder.stop();
    return;
  }
  clearPreview();
  announce("The local recording has been discarded.");
}
startButton?.addEventListener("click", () => void beginRecording());
stopButton?.addEventListener("click", stopRecording);
discardButton?.addEventListener("click", discardRecording);
globalThis.addEventListener?.("pagehide", () => {
  if (recordingTimer) globalThis.clearTimeout(recordingTimer);
  discardAfterStop = true;
  if (recorder?.state === "recording") recorder.stop();
  stopTracks();
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
});
