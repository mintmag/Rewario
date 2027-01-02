import { getSupabaseClient } from "./supabase.js";

const supabase = getSupabaseClient();
const form = document.querySelector("#recipient-thank-you-form");
const giftCodeInput = document.querySelector("#gift-code");
const verifyButton = document.querySelector("#verify-gift-code");
const scanButton = document.querySelector("#scan-gift-code");
const scannerPanel = document.querySelector("#scanner-panel");
const scannerVideo = document.querySelector("#scanner-video");
const scannerStatus = document.querySelector("#scanner-status");
const stopScannerButton = document.querySelector("#stop-scanner");
const statusMessage = document.querySelector("#gift-code-status");
const composer = document.querySelector("#thank-you-composer");
const successPanel = document.querySelector("#thank-you-success");
const messageInput = document.querySelector("#message-text");
const messageCount = document.querySelector("#message-count");
const messageLimit = document.querySelector("#message-limit");
const responseWindowHint = document.querySelector("#response-window-hint");
const mediaInput = document.querySelector("#media-file");
const recordingPreview = document.querySelector("#recording-preview");
const recordingSection = document.querySelector(".recording-section");
const recordVoiceButton = document.querySelector("#record-voice");
const recordVideoButton = document.querySelector("#record-video");
const sharingConsent = document.querySelector("#sharing-consent");
const submitButton = document.querySelector("#send-thank-you");

let verifiedCode = "";
let verifiedPolicy = null;
let selectedMediaFile = null;
let previewUrl = null;
let activeRecorder = null;
let activeStream = null;
let recordingTimer = null;
let scanning = false;
let scannerStream = null;

function setStatus(message, state = "info") {
  statusMessage.textContent = message;
  statusMessage.dataset.state = state;
}

function responseData(result) {
  if (result?.error) throw new Error(result.error.message || "The request could not be completed.");
  const data = result?.data;
  if (!data || data.success === false) throw new Error(data?.message || "The request could not be completed.");
  return data.data && typeof data.data === "object" ? data.data : data;
}

async function invoke(name, body) {
  const result = await supabase.functions.invoke(name, { body });
  return responseData(result);
}

function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  recordingPreview.replaceChildren();
  recordingPreview.hidden = true;
}

function showPreview(file) {
  clearPreview();
  previewUrl = URL.createObjectURL(file);
  const type = file.type.toLowerCase();
  const player = document.createElement(type.startsWith("video/") ? "video" : "audio");
  player.controls = true;
  player.src = previewUrl;
  if (player.tagName === "VIDEO") player.playsInline = true;
  recordingPreview.append(player);
  recordingPreview.hidden = false;
}

function baseMimeType(file) {
  return String(file?.type || "").toLowerCase().split(";")[0];
}

function validateMediaFile(file) {
  const mime = baseMimeType(file);
  if (!mime.startsWith("audio/") && !mime.startsWith("video/")) {
    throw new Error("Choose an audio or video recording.");
  }
  const maxBytes = mime.startsWith("audio/") ? 25 * 1024 * 1024 : 50 * 1024 * 1024;
  if (file.size <= 0 || file.size > maxBytes) {
    throw new Error(mime.startsWith("audio/") ? "Keep voice notes under 25 MB." : "Keep videos under 50 MB.");
  }
  return mime;
}

function checkDuration(file) {
  return new Promise((resolve, reject) => {
    const mime = baseMimeType(file);
    const media = document.createElement(mime.startsWith("video/") ? "video" : "audio");
    const url = URL.createObjectURL(file);
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      const duration = Number(media.duration);
      URL.revokeObjectURL(url);
      if (Number.isFinite(duration) && duration > 60.5) reject(new Error("Keep recordings to 60 seconds or less."));
      else resolve();
    };
    media.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This recording could not be opened. Choose another file."));
    };
    media.src = url;
  });
}

async function checkGiftCode() {
  const code = giftCodeInput.value.trim().toUpperCase();
  giftCodeInput.value = code;
  composer.hidden = true;
  verifiedCode = "";
  verifiedPolicy = null;
  if (!/^(RW|RS)[A-F0-9]{30}$/.test(code)) {
    setStatus("Enter the 32-character gift code printed on your Rewario card.", "error");
    return;
  }
  verifyButton.disabled = true;
  setStatus("Checking your gift code…");
  try {
    const result = await invoke("check-recipient-thank-you-code", { gift_code: code });
    verifiedCode = code;
    verifiedPolicy = result;
    messageLimit.textContent = String(result.max_text_chars || 500);
    messageInput.maxLength = Number(result.max_text_chars || 500);
    messageCount.textContent = String(messageInput.value.length);
    messageInput.disabled = result.allow_text !== true;
    recordVoiceButton.hidden = result.allow_voice !== true;
    recordVideoButton.hidden = result.allow_video !== true;
    if (recordingSection) recordingSection.hidden = result.allow_voice !== true && result.allow_video !== true;
    if (result.response_window_ends_at) {
      const date = new Date(result.response_window_ends_at);
      responseWindowHint.textContent = "You can respond until " + date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) + ".";
    }
    if (result.allow_text !== true && result.allow_voice !== true && result.allow_video !== true) {
      setStatus("Thank-you responses are temporarily unavailable for this gift.", "error");
      return;
    }
    composer.hidden = false;
    setStatus("Gift code verified. Your response will be private to the sender.", "success");
  } catch (error) {
    setStatus(error?.message || "This gift code could not be verified.", "error");
  } finally {
    verifyButton.disabled = false;
  }
}

function stopScanner() {
  scanning = false;
  if (scannerStream) scannerStream.getTracks().forEach((track) => track.stop());
  scannerStream = null;
  scannerVideo.srcObject = null;
  scannerPanel.hidden = true;
}

async function startScanner() {
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
    setStatus("Camera scanning is not supported here. Enter the gift code manually.", "error");
    return;
  }
  try {
    const detector = new BarcodeDetector({ formats: ["code_128"] });
    scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    scannerVideo.srcObject = scannerStream;
    await scannerVideo.play();
    scannerPanel.hidden = false;
    scannerStatus.textContent = "Point your camera at the barcode on the back of the card.";
    scanning = true;
    const scanFrame = async () => {
      if (!scanning) return;
      try {
        const codes = await detector.detect(scannerVideo);
        const rawValue = codes?.[0]?.rawValue;
        if (rawValue) {
          giftCodeInput.value = rawValue.trim().toUpperCase();
          stopScanner();
          await checkGiftCode();
          return;
        }
      } catch {
        // Continue scanning; camera frames can be temporarily undecodable.
      }
      if (scanning) requestAnimationFrame(scanFrame);
    };
    requestAnimationFrame(scanFrame);
  } catch (error) {
    stopScanner();
    setStatus(error?.message || "Camera access was not available. Enter the gift code manually.", "error");
  }
}

function supportedRecorderMime(type) {
  const candidates = type === "audio"
    ? ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg"]
    : ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/mp4", "video/webm"];
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) || "";
}

function stopRecording() {
  if (recordingTimer) clearTimeout(recordingTimer);
  recordingTimer = null;
  if (activeRecorder && activeRecorder.state !== "inactive") activeRecorder.stop();
  recordVoiceButton.textContent = "Record voice note";
  recordVideoButton.textContent = "Record video";
}

async function startRecording(type) {
  if (!navigator.mediaDevices?.getUserMedia || !("MediaRecorder" in window)) {
    setStatus("Recording is not supported by this browser. Choose an existing file instead.", "error");
    return;
  }
  if (activeRecorder && activeRecorder.state !== "inactive") {
    stopRecording();
    return;
  }
  try {
    clearPreview();
    selectedMediaFile = null;
    mediaInput.value = "";
    const stream = await navigator.mediaDevices.getUserMedia(type === "audio"
      ? { audio: true, video: false }
      : { audio: true, video: true });
    activeStream = stream;
    const mimeType = supportedRecorderMime(type);
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    activeRecorder = recorder;
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };
    recorder.onerror = () => {
      setStatus("The recording could not be completed. Please try again.", "error");
      stopRecording();
    };
    recorder.onstop = () => {
      const actualMime = baseMimeType({ type: recorder.mimeType || (type === "audio" ? "audio/webm" : "video/webm") });
      const blob = new Blob(chunks, { type: actualMime });
      activeStream?.getTracks().forEach((track) => track.stop());
      activeStream = null;
      activeRecorder = null;
      if (!blob.size) {
        setStatus("No recording was captured. Please try again.", "error");
        return;
      }
      const extension = actualMime.split("/")[1] || (type === "audio" ? "webm" : "webm");
      selectedMediaFile = new File([blob], "rewario-thank-you." + extension, { type: actualMime });
      showPreview(selectedMediaFile);
      setStatus("Recording ready. You can send it with an optional note.", "success");
    };
    recorder.start();
    recordVoiceButton.textContent = type === "audio" ? "Stop recording" : "Record voice note";
    recordVideoButton.textContent = type === "video" ? "Stop recording" : "Record video";
    setStatus(type === "audio" ? "Recording your voice note…" : "Recording your video…");
    recordingTimer = setTimeout(stopRecording, 60000);
  } catch (error) {
    activeStream?.getTracks().forEach((track) => track.stop());
    activeStream = null;
    activeRecorder = null;
    setStatus(error?.message || "Microphone or camera access was not available.", "error");
  }
}

async function uploadMedia(file) {
  const mimeType = validateMediaFile(file);
  await checkDuration(file);
  const created = await invoke("upload-recipient-thank-you-media", {
    action: "create",
    gift_code: verifiedCode,
    mime_type: mimeType,
    size_bytes: file.size,
    file_name: file.name || "rewario-thank-you",
    sharing_consent: sharingConsent.checked,
  });
  if (!created.media_id || !created.path || !created.upload_token || !created.confirmation_token || !created.bucket) {
    throw new Error("The secure upload could not be prepared.");
  }
  const upload = await supabase.storage.from(created.bucket).uploadToSignedUrl(
    created.path,
    created.upload_token,
    file,
    { contentType: mimeType, upsert: false },
  );
  if (upload.error) throw new Error(upload.error.message || "The recording upload failed.");
  const completed = await invoke("upload-recipient-thank-you-media", {
    action: "complete",
    gift_code: verifiedCode,
    media_id: created.media_id,
    confirmation_token: created.confirmation_token,
  });
  if (completed.media_id && completed.media_id !== created.media_id) {
    throw new Error("The uploaded recording could not be matched to this gift.");
  }
  return created.media_id;
}

giftCodeInput.addEventListener("input", () => {
  giftCodeInput.value = giftCodeInput.value.toUpperCase().replace(/[^A-F0-9RW]/g, "").slice(0, 32);
  composer.hidden = true;
  verifiedCode = "";
  verifiedPolicy = null;
  selectedMediaFile = null;
  mediaInput.value = "";
  sharingConsent.checked = false;
  clearPreview();
});
verifyButton.addEventListener("click", checkGiftCode);
scanButton.addEventListener("click", startScanner);
stopScannerButton.addEventListener("click", stopScanner);
recordVoiceButton.addEventListener("click", () => startRecording("audio"));
recordVideoButton.addEventListener("click", () => startRecording("video"));
mediaInput.addEventListener("change", async () => {
  const file = mediaInput.files?.[0] || null;
  selectedMediaFile = file;
  if (!file) { clearPreview(); return; }
  try {
    validateMediaFile(file);
    await checkDuration(file);
    showPreview(file);
    setStatus("Recording selected. Add an optional note and send when ready.", "success");
  } catch (error) {
    selectedMediaFile = null;
    mediaInput.value = "";
    clearPreview();
    setStatus(error?.message || "This file cannot be used.", "error");
  }
});
messageInput.addEventListener("input", () => {
  messageCount.textContent = String(messageInput.value.length);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!verifiedCode || !verifiedPolicy) {
    setStatus("Verify your gift code before sending a response.", "error");
    return;
  }
  const messageText = messageInput.value.trim();
  if (!messageText && !selectedMediaFile) {
    setStatus("Write a short note or attach a voice/video recording.", "error");
    return;
  }
  if (selectedMediaFile && !sharingConsent.checked) {
    setStatus("Confirm that you have permission to share the recording.", "error");
    return;
  }
  submitButton.disabled = true;
  submitButton.textContent = "Sending securely…";
  try {
    let mediaId = null;
    if (selectedMediaFile) mediaId = await uploadMedia(selectedMediaFile);
    await invoke("submit-recipient-thank-you-response", {
      gift_code: verifiedCode,
      message_text: messageText || null,
      media_id: mediaId,
    });
    form.hidden = true;
    successPanel.hidden = false;
    stopScanner();
    stopRecording();
    clearPreview();
  } catch (error) {
    setStatus(error?.message || "Your thank-you could not be sent. Please try again.", "error");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Send private thank-you";
  }
});

const initialCode = new URLSearchParams(window.location.search).get("code");
if (initialCode) {
  giftCodeInput.value = initialCode.toUpperCase();
  checkGiftCode();
}
