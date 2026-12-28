import { validateGiftMediaRecording } from "./services/media.service.js";

const kind = document.querySelector("#gift-media-kind");
const startButton = document.querySelector("#gift-media-start");
const stopButton = document.querySelector("#gift-media-stop");
const discardButton = document.querySelector("#gift-media-discard");
const fileInput = document.querySelector("#gift-media-file");
const status = document.querySelector("#gift-media-status");
const audioPreview = document.querySelector("#gift-media-audio-preview");
const videoPreview = document.querySelector("#gift-media-video-preview");
const consentInput = document.querySelector("#gift-media-sharing-consent");
const cameraControls = document.querySelector("#gift-media-camera-controls");
const cameraSelect = document.querySelector("#gift-media-camera");

let recorder = null;
let stream = null;
let chunks = [];
let recordingBlob = null;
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
  recordingBlob = null;
  audioPreview?.removeAttribute("src");
  if (videoPreview) {
    videoPreview.pause();
    videoPreview.srcObject = null;
    videoPreview.removeAttribute("src");
    videoPreview.hidden = true;
    videoPreview.controls = true;
    videoPreview.muted = true;
    videoPreview.load();
  }
  if (audioPreview) { audioPreview.hidden = true; audioPreview.load(); }
  if (discardButton) discardButton.disabled = true;
}
function showPreview(blob, mediaKind) {
  clearPreview();
  recordingBlob = blob;
  recordingUrl = URL.createObjectURL(blob);
  const preview = mediaKind === "video" ? videoPreview : audioPreview;
  if (preview) {
    preview.src = recordingUrl;
    preview.hidden = false;
    if (mediaKind === "video") {
      preview.controls = true;
      preview.muted = false;
    }
    preview.load();
  }
  if (discardButton) discardButton.disabled = false;
  announce("Your " + (mediaKind === "video" ? "video" : "voice message") +
    " is ready. It will be added when you save your order.", "success");
}
function finishRecording() {
  if (recordingTimer) globalThis.clearTimeout(recordingTimer);
  recordingTimer = null;
  stopTracks();
  if (videoPreview?.srcObject) {
    videoPreview.pause();
    videoPreview.srcObject = null;
  }
  if (discardAfterStop) {
    discardAfterStop = false;
    chunks = [];
    recorder = null;
    clearPreview();
    startButton.disabled = false;
    stopButton.disabled = true;
    kind.disabled = false;
    announce("Your recording has been discarded.");
    return;
  }
  const type = recorder?.mimeType || chunks[0]?.type || "";
  const blob = new Blob(chunks, { type });
  chunks = [];
  recorder = null;
  try {
    validateGiftMediaRecording(blob);
    showPreview(blob, kind.value);
  } catch (error) {
    clearPreview();
    announce(error.message || "Your recording could not be prepared. Please try again.", "error");
  }
  startButton.disabled = false;
  stopButton.disabled = true;
  kind.disabled = false;
}
function syncMediaKind() {
  if (cameraControls) cameraControls.hidden = kind?.value !== "video";
  if (kind?.value !== "video" && videoPreview?.srcObject) {
    videoPreview.pause();
    videoPreview.srcObject = null;
    videoPreview.hidden = true;
    stopTracks();
  }
}
kind?.addEventListener("change", syncMediaKind);
syncMediaKind();

async function beginRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    announce("This browser does not support recording. Choose a voice or video file from your device instead.", "error");
    return;
  }
  clearPreview();
  chunks = [];
  startButton.disabled = true;
  stopButton.disabled = true;
  kind.disabled = true;
  if (cameraSelect) cameraSelect.disabled = true;
  announce("Requesting permission to use your " + (kind.value === "video" ? "camera and microphone" : "microphone") + "…");
  try {
    const video = kind.value === "video"
      ? { facingMode: { exact: cameraSelect?.value || "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : false;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
    if (kind.value === "video" && videoPreview) {
      videoPreview.pause();
      videoPreview.removeAttribute("src");
      videoPreview.srcObject = stream;
      videoPreview.controls = false;
      videoPreview.muted = true;
      videoPreview.hidden = false;
      await videoPreview.play();
    }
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
      if (videoPreview?.srcObject) {
        videoPreview.pause();
        videoPreview.srcObject = null;
        videoPreview.hidden = true;
      }
      recorder = null;
      chunks = [];
      startButton.disabled = false;
      stopButton.disabled = true;
      kind.disabled = false;
      if (cameraSelect) cameraSelect.disabled = false;
      announce("We couldn't finish your recording. Please try again.", "error");
    }, { once: true });
    recorder.start(1000);
    stopButton.disabled = false;
    announce("Recording in progress. It will stop automatically after 60 seconds.");
    recordingTimer = globalThis.setTimeout(() => {
      if (recorder?.state === "recording") recorder.stop();
    }, 60000);
  } catch (error) {
    stopTracks();
    if (videoPreview?.srcObject) {
      videoPreview.pause();
      videoPreview.srcObject = null;
      videoPreview.hidden = true;
    }
    recorder = null;
    startButton.disabled = false;
    stopButton.disabled = true;
    kind.disabled = false;
    if (cameraSelect) cameraSelect.disabled = false;
    const denied = error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError";
    announce(denied
      ? "Camera or microphone permission was not granted. You can choose a recording from your device instead."
      : "Recording could not start on this device. You can choose a recording from your device instead.", "error");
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
  if (fileInput) fileInput.value = "";
  announce("Your recording has been discarded.");
}
function chooseDeviceFile() {
  const file = fileInput?.files?.[0];
  if (!file) return;
  try {
    const validation = validateGiftMediaRecording(file);
    kind.value = validation.mediaType;
    syncMediaKind();
    showPreview(file, validation.mediaType);
  } catch (error) {
    clearPreview();
    fileInput.value = "";
    announce(error.message || "Choose a supported voice or video file.", "error");
  }
}

startButton?.addEventListener("click", () => void beginRecording());
stopButton?.addEventListener("click", stopRecording);
discardButton?.addEventListener("click", discardRecording);
fileInput?.addEventListener("change", chooseDeviceFile);

export function getGiftMediaRecording() {
  if (!recordingBlob) return null;
  return {
    blob: recordingBlob,
    mediaType: recordingBlob.type.startsWith("video/") ? "video" : "audio",
    sharingConsent: consentInput?.checked === true
  };
}

export function clearGiftMediaRecording() {
  clearPreview();
  if (fileInput) fileInput.value = "";
  if (consentInput) consentInput.checked = false;
}

globalThis.addEventListener?.("pagehide", () => {
  if (recordingTimer) globalThis.clearTimeout(recordingTimer);
  discardAfterStop = true;
  if (recorder?.state === "recording") recorder.stop();
  stopTracks();
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingBlob = null;
});
