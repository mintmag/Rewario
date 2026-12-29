import { getSupabaseClient } from "/js/supabase.js";
import { getRuntimeConfig } from "/js/config.js";

const status = document.querySelector("#thankyou-status");
const compose = document.querySelector("#thankyou-compose");
const closed = document.querySelector("#thankyou-closed");
const form = document.querySelector("#thankyou-form");
const message = document.querySelector("#thankyou-message");
const count = document.querySelector("#thankyou-count");
const submit = document.querySelector("#thankyou-submit");
const expiry = document.querySelector("#thankyou-expiry");
const recordVoiceButton = document.querySelector("#thankyou-record-voice");
const recordVideoButton = document.querySelector("#thankyou-record-video");
const stopRecordingButton = document.querySelector("#thankyou-stop-recording");
const recordingStatus = document.querySelector("#thankyou-recording-status");
const cameraSelect = document.querySelector("#thankyou-camera");
const audioPreview = document.querySelector("#thankyou-audio-preview");
const videoPreview = document.querySelector("#thankyou-video-preview");
const params = new URLSearchParams(window.location.search);
const fragmentParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
const reference = (params.get("ref") || "").trim().toUpperCase();
const token = (fragmentParams.get("token") || "").trim();

let recorder = null;
let recorderStream = null;
let recorderStartedAt = 0;
let recorderTimeout = null;
let recorderKind = null;
let recorderChunks = [];
let uploadedVoice = null;
let uploadedVideo = null;
let audioPreviewUrl = null;
let videoPreviewUrl = null;

function showStatus(text, kind = "info") {
  status.textContent = text;
  status.dataset.kind = kind;
  status.hidden = false;
}
function showRecordingStatus(text, kind = "info") {
  recordingStatus.textContent = text;
  recordingStatus.dataset.kind = kind;
}
function hideSensitiveUrl() {
  try {
    const clean = new URL(window.location.href);
    clean.search = "";
    clean.hash = "";
    window.history.replaceState({}, document.title, clean.pathname);
  } catch { /* Keep the page usable if browser history is unavailable. */ }
}
function formatExpiry(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Your seven-day response window is active.";
  return "You can send one response until " + date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) + ".";
}
async function invoke(action, extra = {}) {
  const client = getSupabaseClient();
  const { data, error } = await client.functions.invoke("surprise-thank-you", {
    body: { action, reference, token, ...extra },
  });
  if (error) throw error;
  if (!data?.success) throw new Error(data?.message || "This Thank You request could not be completed.");
  return data.data || {};
}
async function uploadRecording(kind, blob, durationSeconds) {
  const config = getRuntimeConfig();
  const formData = new FormData();
  formData.append("reference", reference);
  formData.append("token", token);
  formData.append("media_kind", kind);
  formData.append("duration_seconds", String(durationSeconds));
  formData.append("file", blob, "rewario-thank-you-" + kind + (blob.type.includes("mp4") ? ".mp4" : ".webm"));
  const response = await fetch(config.supabaseUrl + "/functions/v1/surprise-thank-you-media", {
    method: "POST",
    headers: { apikey: config.supabasePublishableKey },
    body: formData,
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The private recording service returned an unreadable response."); }
  if (!response.ok || payload?.success !== true || !payload?.data?.object_reference) {
    throw new Error(payload?.message || "Your recording could not be saved privately.");
  }
  return {
    object_reference: payload.data.object_reference,
    duration_seconds: payload.data.duration_seconds,
  };
}
function updateRecordingButtons() {
  const busy = Boolean(recorder);
  recordVoiceButton.disabled = busy || Boolean(uploadedVoice) || submit.disabled;
  recordVideoButton.disabled = busy || Boolean(uploadedVideo) || submit.disabled;
  stopRecordingButton.disabled = !busy;
  cameraSelect.disabled = busy || Boolean(uploadedVideo);
}
function stopTracks() {
  if (recorderTimeout) clearTimeout(recorderTimeout);
  recorderTimeout = null;
  if (recorderStream) {
    recorderStream.getTracks().forEach((track) => track.stop());
    recorderStream = null;
  }
}
function mediaTypeFor(kind) {
  const choices = kind === "voice"
    ? ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]
    : ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
  return choices.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}
async function startRecording(kind) {
  if (recorder || submit.disabled) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showRecordingStatus("Recording is not supported in this browser. You can still send a text Thank You.", "error");
    return;
  }
  if ((kind === "voice" && uploadedVoice) || (kind === "video" && uploadedVideo)) return;
  try {
    recorderKind = kind;
    const constraints = kind === "voice"
      ? { audio: true }
      : { audio: true, video: { facingMode: { ideal: cameraSelect.value || "environment" } } };
    recorderStream = await navigator.mediaDevices.getUserMedia(constraints);
    if (kind === "video") {
      videoPreview.pause();
      videoPreview.removeAttribute("src");
      videoPreview.srcObject = recorderStream;
      videoPreview.muted = true;
      videoPreview.hidden = false;
      await videoPreview.play().catch(() => {});
    }
    const mimeType = mediaTypeFor(kind);
    recorder = new MediaRecorder(recorderStream, mimeType ? { mimeType } : undefined);
    recorderChunks = [];
    recorderStartedAt = performance.now();
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data?.size) recorderChunks.push(event.data);
    });
    recorder.addEventListener("stop", async () => {
      const elapsed = Math.min(30, Math.max(0.1, (performance.now() - recorderStartedAt) / 1000));
      const finalKind = recorderKind;
      const finalType = recorder.mimeType || recorderChunks[0]?.type || (finalKind === "voice" ? "audio/webm" : "video/webm");
      const blob = new Blob(recorderChunks, { type: finalType });
      recorder = null;
      stopTracks();
      updateRecordingButtons();
      if (finalKind === "video") {
        videoPreview.pause();
        videoPreview.srcObject = null;
        videoPreview.muted = false;
      }
      if (blob.size < 16) {
        showRecordingStatus("The recording was too short. Please try again.", "error");
        return;
      }
      showRecordingStatus("Saving your private " + finalKind + " recording…");
      try {
        const uploaded = await uploadRecording(finalKind, blob, elapsed);
        if (finalKind === "voice") {
          uploadedVoice = uploaded;
          if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
          audioPreviewUrl = URL.createObjectURL(blob);
          audioPreview.src = audioPreviewUrl;
          audioPreview.hidden = false;
        } else {
          uploadedVideo = uploaded;
          if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
          videoPreviewUrl = URL.createObjectURL(blob);
          videoPreview.src = videoPreviewUrl;
          videoPreview.hidden = false;
        }
        showRecordingStatus("Your " + finalKind + " recording is saved privately and ready to send.");
      } catch (error) {
        showRecordingStatus(error.message || "The recording could not be saved. Please record it again.", "error");
      }
      updateRecordingButtons();
    }, { once: true });
    recorder.start(250);
    showRecordingStatus("Recording " + kind + "… It will stop automatically at 30 seconds.");
    updateRecordingButtons();
    recorderTimeout = setTimeout(() => {
      if (recorder?.state === "recording") recorder.stop();
    }, 30_000);
  } catch (error) {
    recorder = null;
    stopTracks();
    if (kind === "video") {
      videoPreview.srcObject = null;
      videoPreview.hidden = true;
    }
    updateRecordingButtons();
    showRecordingStatus(error.message || "Camera or microphone access was not granted.", "error");
  }
}
function finishRecording() {
  if (recorder?.state === "recording") recorder.stop();
}

message?.addEventListener("input", () => { count.textContent = String(message.value.length); });
recordVoiceButton?.addEventListener("click", () => startRecording("voice"));
recordVideoButton?.addEventListener("click", () => startRecording("video"));
stopRecordingButton?.addEventListener("click", finishRecording);
window.addEventListener("pagehide", () => {
  if (recorder?.state === "recording") recorder.stop();
  stopTracks();
  if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
  if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
});

async function initialise() {
  if (!/^RWTH[A-F0-9]{16}$/.test(reference) || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) {
    showStatus("This card link is incomplete. Please use the full access link printed on your Rewario card.", "error");
    return;
  }
  try {
    const result = await invoke("open");
    hideSensitiveUrl();
    if (result.has_response) {
      closed.textContent = "Your Thank You has already been sent. Thank you for taking a moment to share your appreciation.";
      closed.hidden = false;
      return;
    }
    if (!result.response_expires_at || new Date(result.response_expires_at).getTime() <= Date.now()) {
      closed.textContent = "The seven-day Thank You response window has ended. Your delivered gift remains unaffected.";
      closed.hidden = false;
      return;
    }
    expiry.textContent = formatExpiry(result.response_expires_at);
    compose.hidden = false;
    updateRecordingButtons();
  } catch (error) {
    showStatus(error.message || "This Thank You link is not active. It becomes available after delivery has been verified.", "error");
  }
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (recorder) {
    showStatus("Stop your recording before sending your Thank You.", "error");
    return;
  }
  const value = String(message.value || "").trim();
  if (value.length > 500 || (!value && !uploadedVoice && !uploadedVideo)) {
    showStatus("Add a text message, a voice recording or a video recording before sending.", "error");
    return;
  }
  submit.disabled = true;
  submit.textContent = "Sending…";
  updateRecordingButtons();
  try {
    await invoke("submit", {
      message_text: value,
      voice_object_reference: uploadedVoice?.object_reference || null,
      voice_duration_seconds: uploadedVoice?.duration_seconds ?? null,
      video_object_reference: uploadedVideo?.object_reference || null,
      video_duration_seconds: uploadedVideo?.duration_seconds ?? null,
    });
    compose.hidden = true;
    closed.textContent = "Your Thank You has been sent privately to the sender. We appreciate you taking the time to share it.";
    closed.hidden = false;
    showStatus("Your Thank You has been sent.", "success");
  } catch (error) {
    showStatus(error.message || "Your Thank You could not be sent. Please try again.", "error");
    submit.disabled = false;
    submit.textContent = "Send my Thank You";
    updateRecordingButtons();
  }
});

initialise();
