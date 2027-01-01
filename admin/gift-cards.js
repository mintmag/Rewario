import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";

const $ = (selector) => document.querySelector(selector);
const statusBox = $("#gc-status");
const identity = $("#gc-identity");
const signOutButton = $("#gc-sign-out");
const designsRoot = $("#gc-designs");
const categorySelect = $("#gc-category");
const uploadDesignSelect = $("#gc-upload-design");
const createForm = $("#gc-create-form");
const uploadForm = $("#gc-upload-form");
let supabase;
let catalogue = { categories: [], designs: [] };
let busy = false;
let currentUserId = null;
const pendingActions = new Set();

function announce(message, error = false) {
  statusBox.textContent = message;
  statusBox.dataset.kind = error ? "error" : "info";
  statusBox.hidden = !message;
}
async function request(options = {}) {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error("Your secure session has expired. Sign in again.");
  const config = getRuntimeConfig();
  const headers = {
    Authorization: "Bearer " + data.session.access_token,
    Accept: "application/json",
    ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers || {}),
  };
  const response = await fetch(config.supabaseUrl.replace(/\/$/, "") + "/functions/v1/admin-gift-card-catalogue", {
    ...options, headers, cache: "no-store", credentials: "omit", redirect: "error",
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error("The card library returned an unreadable response."); }
  if (!response.ok || payload?.success !== true) throw new Error(payload?.message || "The card library request failed.");
  return payload.data;
}
function addText(parent, tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text ?? "";
  if (className) node.className = className;
  parent.append(node);
  return node;
}
function fillSelect(select, rows, placeholder, valueField, labelField) {
  select.replaceChildren();
  const first = document.createElement("option");
  first.value = "";
  first.textContent = placeholder;
  select.append(first);
  rows.forEach((row) => {
    const option = document.createElement("option");
    option.value = row[valueField];
    option.textContent = row[labelField];
    select.append(option);
  });
}
function makeAction(label, action, design, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "gc-action";
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener("click", () => mutate(action, design.id));
  return button;
}
function render() {
  fillSelect(categorySelect, catalogue.categories.filter((item) => item.is_active), "Choose a category", "id", "category_name");
  const drafts = catalogue.designs.filter((item) => item.publication_status === "draft");
  fillSelect(uploadDesignSelect, drafts, "Choose a draft design", "id", "design_name");
  designsRoot.replaceChildren();
  if (!catalogue.designs.length) {
    addText(designsRoot, "p", "No card-design records exist yet. Create the first draft above.", "gc-muted");
    return;
  }
  catalogue.designs.forEach((design) => {
    const card = document.createElement("article");
    card.className = "gc-design-card";
    if (design.preview_url) {
      const image = document.createElement("img");
      image.src = design.preview_url;
      image.alt = design.design_name + " card preview";
      image.loading = "lazy";
      image.decoding = "async";
      card.append(image);
    } else {
      const empty = addText(card, "div", "PREVIEW REQUIRED", "gc-design-card__empty");
      empty.setAttribute("aria-label", "Preview artwork required");
    }
    const body = document.createElement("div");
    body.className = "gc-design-card__body";
    addText(body, "h3", design.design_name);
    addText(body, "p", design.design_code + " · v" + design.design_version, "gc-muted");
    addText(body, "p", design.category?.category_name || "Uncategorised", "gc-muted");
    addText(body, "p", (design.supported_contexts || []).map((item) => item === "digital_gift" ? "Digital Gifts" : "Surprises").join(" · "), "gc-design-card__contexts");
    addText(body, "p", (design.is_active ? "Active" : "Inactive") + " · " + design.publication_status, "gc-design-card__status");
    const activeAssets = (design.assets || []).filter((asset) => asset.is_active);
    const assetSummary = activeAssets.map((asset) => asset.asset_role + (asset.asset_role === "preview" ? " · rights review: " + (asset.review_status || "pending") : "")).join(", ");
    addText(body, "p", assetSummary ? "Assets: " + assetSummary : "No active artwork assets", "gc-muted");
    const retiredPreviews = (design.assets || []).filter((asset) => asset.asset_role === "preview" && !asset.is_active);
    if (retiredPreviews.length) {
      addText(body, "p", "Previous preview versions: " + retiredPreviews.length + " (retained for audit; not publishable)", "gc-muted");
    }
    (design.assets || []).forEach((asset) => {
      const history = document.createElement("details");
      history.className = "gc-asset-history";
      const summary = document.createElement("summary");
      summary.textContent = (asset.asset_role || "Artwork") + " · " + (asset.is_active ? "active version" : "retained version") + " · " + (asset.review_status || "not reviewed");
      history.append(summary);
      (asset.version_history || []).forEach((entry) => {
        const event = document.createElement("section");
        event.className = "gc-asset-history__event";
        const when = entry.occurred_at ? new Date(entry.occurred_at).toLocaleString() : "Timestamp unavailable";
        const heading = entry.event === "uploaded" ? "Uploaded · " + when : "Review: " + String(entry.decision || "unknown") + " · " + when;
        addText(event, "strong", heading);
        if (entry.actor_user_id) addText(event, "p", "Administrator: " + entry.actor_user_id, "gc-muted");
        if (entry.reason) addText(event, "p", "Reason: " + entry.reason);
        if (entry.evidence_reference) addText(event, "p", "Evidence reference: " + entry.evidence_reference);
        if (entry.rights_provenance) {
          const rights = entry.rights_provenance;
          addText(event, "p", "Rights basis: " + (rights.rights_basis || "not recorded") + " · Holder: " + (rights.licensor || "not recorded"));
          addText(event, "p", "Licence: " + (rights.license_name || "not recorded"));
          if (rights.source_url) addText(event, "p", "Source: " + rights.source_url);
          if (rights.evidence_reference) addText(event, "p", "Upload evidence: " + rights.evidence_reference);
        }
        history.append(event);
      });
      if (!(asset.version_history || []).length) addText(history, "p", "No upload or review audit entries were found.", "gc-muted");
      body.append(history);
    });
    const actions = document.createElement("div");
    actions.className = "gc-design-card__actions";
    activeAssets.filter((asset) => asset.asset_role === "preview" && asset.review_status !== "approved").forEach((asset) => {
      const reviewButton = document.createElement("button");
      reviewButton.type = "button";
      reviewButton.className = "gc-action";
      reviewButton.textContent = "Approve preview rights";
      reviewButton.disabled = asset.uploaded_by === currentUserId;
      reviewButton.title = reviewButton.disabled ? "The uploader cannot review their own artwork." : "Independently review the recorded commercial-use rights.";
      reviewButton.addEventListener("click", () => reviewAsset(asset, "approved"));
      actions.append(reviewButton);
      const rejectButton = document.createElement("button");
      rejectButton.type = "button";
      rejectButton.className = "gc-action";
      rejectButton.textContent = "Reject artwork";
      rejectButton.disabled = asset.uploaded_by === currentUserId;
      rejectButton.title = rejectButton.disabled ? "The uploader cannot review their own artwork." : "Record a rejection with supporting evidence and reasons.";
      rejectButton.addEventListener("click", () => reviewAsset(asset, "rejected"));
      actions.append(rejectButton);
    });
    if (design.publication_status === "draft" || (design.publication_status === "published" && !design.is_active)) {
      actions.append(makeAction(design.publication_status === "draft" ? "Publish" : "Resume", "publish", design, !design.preview_url));
    }
    if (design.publication_status === "published" && design.is_active) actions.append(makeAction("Pause", "pause", design));
    if (design.publication_status !== "archived") actions.append(makeAction("Archive", "archive", design));
    body.append(actions);
    card.append(body);
    designsRoot.append(card);
  });
}
async function load() {
  if (busy) return false;
  busy = true;
  $("#gc-refresh").disabled = true;
  try {
    catalogue = await request();
    render();
    announce("Card-design library refreshed from the server.");
    return true;
  } catch (error) {
    announce(error instanceof Error ? error.message : "The card library could not be loaded.", true);
    return false;
  } finally {
    busy = false;
    $("#gc-refresh").disabled = false;
  }
}
async function reviewAsset(asset, decision) {
  const lockKey = "review:" + asset.id;
  if (pendingActions.has(lockKey)) return;
  pendingActions.add(lockKey);
  try {
    const evidenceReference = globalThis.prompt("Enter the contract, licence, ownership proof or internal approval reference you checked (at least 8 characters).");
    if (evidenceReference === null) return;
    if (evidenceReference.trim().length < 8) return announce("A review evidence reference of at least 8 characters is required.", true);
    const reason = globalThis.prompt("Record the independent review findings and decision (at least 20 characters).");
    if (reason === null) return;
    if (reason.trim().length < 20) return announce("A review reason of at least 20 characters is required.", true);
    const verb = decision === "approved" ? "Approve" : "Reject";
    if (!globalThis.confirm(verb + " this preview artwork? The review, reason and evidence reference will be audited.")) return;
    await request({ method: "POST", body: JSON.stringify({ action: "review_asset", asset_id: asset.id, decision, reason: reason.trim(), evidence_reference: evidenceReference.trim() }) });
    const refreshed = await load();
    if (refreshed) announce("Independent artwork " + decision + " decision recorded and current server state reloaded. Publication remains a separate action.");
    else announce("The review request was accepted, but the current catalogue state could not be reloaded. Refresh before taking another action.", true);
  } catch (error) {
    announce(error instanceof Error ? error.message : "The artwork review could not be confirmed.", true);
  } finally {
    pendingActions.delete(lockKey);
  }
}
async function mutate(action, designId) {
  const lockKey = "design:" + designId;
  if (pendingActions.has(lockKey)) return;
  pendingActions.add(lockKey);
  try {
    const reason = globalThis.prompt("Enter the reason for this administrative change (at least 20 characters).");
    if (reason === null) return;
    if (reason.trim().length < 20) {
      announce("A reason of at least 20 characters is required.", true);
      return;
    }
    const verb = action === "publish" ? "Publish" : action === "pause" ? "Pause" : "Archive";
    if (!globalThis.confirm(verb + " this card design? The action will be audited.")) return;
    await request({ method: "POST", body: JSON.stringify({ action, design_id: designId, reason: reason.trim() }) });
    const refreshed = await load();
    if (refreshed) announce("The design " + action + " action was recorded; its displayed status now reflects the server catalogue.");
    else announce("The action request was accepted, but the current catalogue state could not be reloaded. Refresh before taking another action.", true);
  } catch (error) {
    announce(error instanceof Error ? error.message : "The catalogue change could not be confirmed.", true);
  } finally {
    pendingActions.delete(lockKey);
  }
}
createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(createForm);
  const contexts = data.getAll("supported_contexts").map(String);
  if (!contexts.length) return announce("Choose at least one gifting context.", true);
  if (pendingActions.has("create-design")) return;
  pendingActions.add("create-design");
  const submitButton = createForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  const body = {
    action: "create",
    design_code: String(data.get("design_code") || "").trim(),
    design_name: String(data.get("design_name") || "").trim(),
    design_description: String(data.get("design_description") || "").trim(),
    category_id: String(data.get("category_id") || ""),
    supported_contexts: contexts,
    aspect_ratio: String(data.get("aspect_ratio") || "portrait"),
  };
  try {
    await request({ method: "POST", body: JSON.stringify(body) });
    createForm.reset();
    createForm.querySelector('input[value="digital_gift"]').checked = true;
    createForm.querySelector('input[value="physical_surprise"]').checked = true;
    const refreshed = await load();
    if (!refreshed) announce("The draft was created, but the catalogue could not be reloaded. Refresh before creating another draft.", true);
    else announce("Design draft created and confirmed in the refreshed catalogue. Upload its preview artwork and commercial-rights details next.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The design draft could not be created.", true);
  } finally {
    pendingActions.delete("create-design");
    submitButton.disabled = false;
  }
});
uploadForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (pendingActions.has("upload-artwork")) return;
  pendingActions.add("upload-artwork");
  const submitButton = uploadForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  const data = new FormData(uploadForm);
  data.set("commercial_use_confirmed", uploadForm.querySelector('[name="commercial_use_confirmed"]').checked ? "true" : "false");
  data.set("modifications_allowed", uploadForm.querySelector('[name="modifications_allowed"]').checked ? "true" : "false");
  try {
    await request({ method: "POST", body: data });
    uploadForm.reset();
    const refreshed = await load();
    if (!refreshed) announce("The artwork upload was accepted, but the catalogue could not be reloaded. Refresh before uploading another version.", true);
    else announce("Artwork uploaded to private storage; the current catalogue and rights-review status have been reloaded.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "Artwork upload could not be completed.", true);
  } finally {
    pendingActions.delete("upload-artwork");
    submitButton.disabled = false;
  }
});
$("#gc-refresh").addEventListener("click", load);
signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try { await signOut(); globalThis.location.assign("/auth/login.html"); }
  catch { announce("Sign out could not be confirmed.", true); signOutButton.disabled = false; }
});
async function start() {
  try {
    supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) {
      identity.textContent = "Not signed in";
      announce("Sign in with an authorised card-catalogue administrator account.", true);
      return;
    }
    currentUserId = data.user.id;
    identity.textContent = data.user.email || "Authenticated administrator";
    signOutButton.hidden = false;
    await load();
  } catch (error) {
    announce(error instanceof Error ? error.message : "Administration could not start.", true);
  }
}
start();
